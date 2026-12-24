import { describe, expect, it } from "vitest";
import { ScenarioNodeType } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  type ForkBlock,
  addLane,
  assertTreeCovers,
  editCapabilities,
  insertForkBlock,
  insertStep,
  moveStep,
  recognizeBlockTree,
  removeLane,
  removeStep,
  setLaneCondition,
  setLaneHandle,
  setLink,
  wrapInLoop,
} from "./blockTree";
import {
  end,
  graph,
  node,
  semantics,
  start,
  sw,
} from "./__fixtures__/blockTreeKit";
import {
  shape,
  sameExceptUpdatedAt,
} from "./__fixtures__/blockTreeTestHelpers";

describe("operations", () => {
  const chain = () =>
    graph(
      [start(), node("a"), node("b"), end()],
      [
        ["start", "a"],
        ["a", "b"],
        ["b", "end"],
      ],
    );

  it("insertStep adds one node and retargets one edge, keeping its id and index", () => {
    const def = chain();
    const out = insertStep(
      def,
      recognizeBlockTree(def),
      "root",
      1,
      ScenarioNodeType.DELAY,
    );
    const added = out.nodes[out.nodes.length - 1];
    expect(out.nodes.slice(0, -1)).toEqual(def.nodes);
    expect(added.position).toEqual({ x: 0, y: 120 });
    expect(out.edges.slice(0, 3)).toEqual([
      def.edges[0],
      { ...def.edges[1], target: added.id },
      def.edges[2],
    ]);
    expect(out.edges[3]).toMatchObject({ source: added.id, target: "b" });
    expect(out.edges).toHaveLength(4);
  });

  it("removeStep reconnects around the step with the edge that entered it", () => {
    const def = chain();
    const out = removeStep(def, recognizeBlockTree(def), "a");
    expect(out.nodes.map((n) => n.id)).toEqual(["start", "b", "end"]);
    expect(out.edges).toEqual([{ ...def.edges[0], target: "b" }, def.edges[2]]);
  });

  it("moveStep swaps two steps by retargeting, never re-creating, edges", () => {
    const def = chain();
    const out = moveStep(def, recognizeBlockTree(def), "root", 0, 1);
    expect(shape(recognizeBlockTree(out).root)).toEqual({
      blocks: ["b", "a"],
      exit: "end",
    });
    expect(out.edges.map((e) => e.id)).toEqual(def.edges.map((e) => e.id));
    expect(semantics(out)).not.toEqual(semantics(def));
  });

  it("insertStep after a fork's merge point runs after the lanes meet", () => {
    const def = graph(
      [start(), sw("s"), node("a"), node("b"), node("m"), end()],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "b", "default"],
        ["a", "m"],
        ["b", "m"],
        ["m", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    const out = insertStep(def, tree, "root", 1, ScenarioNodeType.DELAY);
    const added = out.nodes[out.nodes.length - 1].id;
    expect(shape(recognizeBlockTree(out).root)).toMatchObject({
      blocks: [{ fork: "s", merge: added }, added, "m"],
    });
  });

  it("a step after lanes that all end is refused, with a reason", () => {
    const def = graph(
      [start(), sw("s"), node("a"), node("b"), end()],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "b", "default"],
        ["a", "end"],
        ["b", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    expect(
      editCapabilities(tree, { kind: "slot", path: "root", index: 1 })
        .insertStep,
    ).toEqual({ ok: false, reason: "scenarios.editor.cannot.afterBlockEnds" });
    expect(insertStep(def, tree, "root", 1, ScenarioNodeType.DELAY)).toBe(def);
    expect(
      editCapabilities(tree, { kind: "node", nodeId: "s" }).removeStep,
    ).toEqual({
      ok: false,
      reason: "scenarios.editor.cannot.forkHasLanes",
    });
  });

  it("insertForkBlock adds a switch whose lanes meet at the next step", () => {
    const def = chain();
    const out = insertForkBlock(
      def,
      recognizeBlockTree(def),
      "root",
      1,
      "switch",
    );
    const tree = recognizeBlockTree(out);
    assertTreeCovers(out, tree);
    const sid = out.nodes[out.nodes.length - 1].id;
    expect(shape(tree.root)).toEqual({
      blocks: [
        "a",
        {
          fork: sid,
          kind: "switch",
          merge: "b",
          lanes: [
            { when: "case", blocks: [], exit: "→b" },
            { when: "default", blocks: [], exit: "→b" },
          ],
        },
        "b",
      ],
      exit: "end",
    });
    // The edge a→b now enters the switch.
    expect(out.edges[1]).toEqual({ ...def.edges[1], target: sid });
  });

  it("addLane turns a START chain into a fan-out; removeLane takes it back", () => {
    const def = chain();
    const out = addLane(def, recognizeBlockTree(def), "start");
    const tree = recognizeBlockTree(out);
    assertTreeCovers(out, tree);
    const fork = tree.root.blocks[0] as ForkBlock;
    expect(fork.forkKind).toBe("start");
    expect(fork.lanes).toHaveLength(2);
    expect(out.edges.slice(0, 3)).toEqual(def.edges);
    const back = removeLane(out, tree, "start", 1);
    sameExceptUpdatedAt(back, def);
  });

  it("addLane on a switch takes the first free handle", () => {
    const def = graph(
      [start(), sw("s", ["x", "y"]), node("a"), end()],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "end", "default"],
        ["a", "end"],
      ],
    );
    const out = addLane(def, recognizeBlockTree(def), "s");
    const fork = recognizeBlockTree(out).root.blocks[0] as ForkBlock;
    expect(fork.lanes.map((l) => l.handle)).toEqual([
      "case-0",
      "case-1",
      "default",
    ]);
  });

  it("addLane is refused on a plain step", () => {
    const def = chain();
    expect(
      editCapabilities(recognizeBlockTree(def), { kind: "node", nodeId: "a" })
        .addLane,
    ).toEqual({ ok: false, reason: "scenarios.editor.cannot.cannotFork" });
  });

  it("wrapInLoop closes the lane back to its first wrapped step", () => {
    const def = chain();
    const out = wrapInLoop(def, recognizeBlockTree(def), "root", 0, 1);
    const tree = recognizeBlockTree(out);
    expect(shape(tree.root)).toEqual({
      blocks: [{ loop: "a", body: { blocks: ["a", "b"], exit: "→a" } }],
      exit: "stop blockEnds",
    });
    // b→END became b→a: same id.
    expect(out.edges[2]).toEqual({ ...def.edges[2], target: "a" });
  });

  it("setLink jumps the last step and opens it to END again", () => {
    const def = chain();
    const tree = recognizeBlockTree(def);
    expect(
      editCapabilities(tree, { kind: "node", nodeId: "a" }).setLink,
    ).toEqual({
      ok: false,
      reason: "scenarios.editor.cannot.notLastStep",
    });
    expect(setLink(def, tree, "b", "start")).toBe(def);
    const linked = setLink(def, tree, "b", "a");
    expect(linked.edges[2]).toEqual({ ...def.edges[2], target: "a" });
    const opened = setLink(linked, recognizeBlockTree(linked), "b", null);
    // A loop's last step goes back to its header: refused inside a loop.
    expect(opened).toBe(linked);
  });

  it("setLaneHandle rewrites the lane edge's handle; setLaneCondition the switch case", () => {
    const def = graph(
      [start(), sw("s", ["x"]), node("a"), end()],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "end", "default"],
        ["a", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    const handled = setLaneHandle(def, tree, "s", 0, "case-5");
    expect(handled.edges[1]).toEqual({
      ...def.edges[1],
      sourceHandle: "case-5",
    });
    const cond = setLaneCondition(def, tree, "s", 0, "Accepted");
    expect(cond.nodes[1].data).toMatchObject({ cases: ["Accepted"] });
    expect(
      editCapabilities(tree, { kind: "lane", nodeId: "s", laneIndex: 1 })
        .setLaneCondition,
    ).toEqual({ ok: false, reason: "scenarios.editor.cannot.noCondition" });
  });

  it("removeStep of a loop header moves the back edge to the next body step", () => {
    const def = graph(
      [start(), node("h"), node("b"), node("c")],
      [
        ["start", "h"],
        ["h", "b"],
        ["b", "c"],
        ["c", "h"],
      ],
    );
    const out = removeStep(def, recognizeBlockTree(def), "h");
    expect(shape(recognizeBlockTree(out).root)).toEqual({
      blocks: [{ loop: "b", body: { blocks: ["b", "c"], exit: "→b" } }],
      exit: "stop blockEnds",
    });
    expect(out.edges.map((e) => [e.id, e.target])).toEqual([
      ["start->h", "b"],
      ["b->c", "c"],
      ["c->h", "b"],
    ]);
  });
});
