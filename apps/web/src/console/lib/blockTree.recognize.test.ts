import { describe, expect, it } from "vitest";
import {
  type ForkBlock,
  type LoopBlock,
  assertTreeCovers,
  recognizeBlockTree,
} from "./blockTree";
import {
  choice,
  end,
  graph,
  node,
  semantics,
  start,
  sw,
} from "./__fixtures__/blockTreeKit";
import {
  shape,
  roundTrip,
  sameExceptUpdatedAt,
  allLoops,
} from "./__fixtures__/blockTreeTestHelpers";

describe("recognizeBlockTree: structures", () => {
  it("an if/else that reconverges continues after the merge", () => {
    const def = graph(
      [start(), sw("s"), node("a"), node("b"), node("m"), node("after"), end()],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "b", "default"],
        ["a", "m"],
        ["b", "m"],
        ["m", "after"],
        ["after", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(shape(tree.root)).toEqual({
      blocks: [
        {
          fork: "s",
          kind: "switch",
          merge: "m",
          lanes: [
            { when: "case", blocks: ["a"], exit: "→m" },
            { when: "default", blocks: ["b"], exit: "→m" },
          ],
        },
        "m",
        "after",
      ],
      exit: "end",
    });
    expect(tree.links).toEqual([]);
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("a switch nested in a lane, reconverging inside it", () => {
    const def = graph(
      [
        start(),
        sw("s"),
        sw("inner", ["x"]),
        node("p"),
        node("q"),
        node("j"),
        node("b"),
        end(),
      ],
      [
        ["start", "s"],
        ["s", "inner", "case-0"],
        ["s", "b", "default"],
        ["inner", "p", "case-0"],
        ["inner", "q", "default"],
        ["p", "j"],
        ["q", "j"],
        ["j", "end"],
        ["b", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(shape(tree.root)).toEqual({
      blocks: [
        {
          fork: "s",
          kind: "switch",
          merge: null,
          lanes: [
            {
              when: "case",
              blocks: [
                {
                  fork: "inner",
                  kind: "switch",
                  merge: "j",
                  lanes: [
                    { when: "case", blocks: ["p"], exit: "→j" },
                    { when: "default", blocks: ["q"], exit: "→j" },
                  ],
                },
                "j",
              ],
              exit: "end",
            },
            { when: "default", blocks: ["b"], exit: "end" },
          ],
        },
      ],
      exit: "stop blockEnds",
    });
    expect(tree.nodePath.get("p")).toEqual({
      path: "root/0/lanes/0/0/lanes/0",
      index: 0,
    });
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("a loop whose body has a switch: back edge structured, exit continues", () => {
    const def = graph(
      [
        start(),
        node("h"),
        sw("s", ["again"]),
        node("body"),
        node("out"),
        end(),
      ],
      [
        ["start", "h"],
        ["h", "s"],
        ["s", "body", "case-0"],
        ["s", "out", "default"],
        ["body", "h"],
        ["out", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(shape(tree.root)).toEqual({
      blocks: [
        {
          loop: "h",
          body: {
            blocks: [
              "h",
              {
                fork: "s",
                kind: "switch",
                merge: null,
                lanes: [
                  { when: "case", blocks: ["body"], exit: "→h" },
                  { when: "default", blocks: [], exit: "→out" },
                ],
              },
            ],
            exit: "stop blockEnds",
          },
        },
        "out",
      ],
      exit: "end",
    });
    const loop = tree.root.blocks[0] as LoopBlock;
    expect(loop.backEdgeIds).toEqual(["body->h"]);
    expect(tree.links).toEqual([]);
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("a loop inside a fork lane", () => {
    const def = graph(
      [start(), choice("c"), node("h"), sw("t", ["more"]), node("x"), end()],
      [
        ["start", "c"],
        ["c", "h", "option-0"],
        ["c", "x", "option-1"],
        ["h", "t"],
        ["t", "h", "case-0"],
        ["t", "end", "default"],
        ["x", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    const fork = tree.root.blocks[0] as ForkBlock;
    expect(fork.forkKind).toBe("choice");
    expect(shape(fork.lanes[0].body)).toEqual({
      blocks: [
        {
          loop: "h",
          body: {
            blocks: [
              "h",
              {
                fork: "t",
                kind: "switch",
                merge: null,
                lanes: [
                  { when: "case", blocks: [], exit: "→h" },
                  { when: "default", blocks: [], exit: "end" },
                ],
              },
            ],
            exit: "stop blockEnds",
          },
        },
      ],
      exit: "stop blockEnds",
    });
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("START fanning out and reconverging", () => {
    const def = graph(
      [start(), node("a"), node("b"), node("j"), end()],
      [
        ["start", "a"],
        ["start", "b"],
        ["a", "j"],
        ["b", "j"],
        ["j", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(shape(tree.root)).toEqual({
      blocks: [
        {
          fork: "start",
          kind: "start",
          merge: "j",
          lanes: [
            { when: "all", blocks: ["a"], exit: "→j" },
            { when: "all", blocks: ["b"], exit: "→j" },
          ],
        },
        "j",
      ],
      exit: "end",
    });
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("an irreducible loop stays a link", () => {
    // a and b reach each other, each entered from the switch: neither
    // dominates the other.
    const def = graph(
      [start(), sw("s", ["x"]), node("a"), node("b")],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "b", "default"],
        ["a", "b"],
        ["b", "a"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(tree.links.map((l) => [l.edge.id, l.role])).toEqual([
      ["b->a", "back"],
    ]);
    expect(allLoops(tree)).toEqual([]);
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("an unreachable island is detached; edges into it are links", () => {
    const def = graph(
      [start(), node("a"), end(), node("i1"), node("i2")],
      [
        ["start", "a"],
        ["a", "end"],
        ["end", "i1"],
        ["i1", "i2"],
        ["i2", "a"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(tree.detached.map(shape)).toEqual([
      { blocks: ["i1", "i2"], exit: "link a" },
    ]);
    expect(tree.links.map((l) => [l.edge.id, l.role])).toEqual([
      ["end->i1", "outOfEnd"],
      ["i2->a", "join"],
    ]);
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("dead edges stay visible: duplicate handle, unpickable, after the first", () => {
    const def = graph(
      [
        start(),
        sw("s", ["x"]),
        node("a"),
        node("b"),
        node("c"),
        node("d"),
        end(),
      ],
      [
        ["start", "s"],
        ["s", "a", "case-0"],
        ["s", "b", "case-0"],
        ["s", "c", "case-9"],
        ["s", "end", "default"],
        ["a", "d"],
        ["a", "end"],
        ["b", "end"],
        ["c", "missing"],
        ["d", "end"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    const fork = tree.root.blocks[0] as ForkBlock;
    expect(fork.lanes.map((l) => l.condition)).toEqual([
      { kind: "case", index: 0, value: "x" },
      { kind: "default" },
      { kind: "ignored" },
      { kind: "unpickable", handle: "case-9" },
    ]);
    const aFork = fork.lanes[0].body.blocks[0] as ForkBlock;
    expect(aFork.forkKind).toBe("extra");
    expect(aFork.lanes.map((l) => l.condition.kind)).toEqual([
      "first",
      "ignored",
    ]);
    expect(shape(fork.lanes[3].body)).toEqual({
      blocks: ["c"],
      exit: "stop dangling",
    });
    expect(tree.links.map((l) => l.role)).toEqual(["dangling"]);
    sameExceptUpdatedAt(roundTrip(def), def);
    expect(semantics(roundTrip(def))).toEqual(semantics(def));
  });

  it("an edge into START and several STARTs", () => {
    const def = graph(
      [start(), node("a"), start("start2"), node("b")],
      [
        ["start", "a"],
        ["a", "start"],
        ["start2", "b"],
      ],
    );
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(tree.origin?.id).toBe("start");
    expect(shape(tree.root)).toEqual({ blocks: ["a"], exit: "link start" });
    expect(tree.detached.map(shape)).toEqual([
      { blocks: ["start2", "b"], exit: "stop noEdge" },
    ]);
    sameExceptUpdatedAt(roundTrip(def), def);
  });

  it("no START: everything is detached", () => {
    const def = graph([node("a"), node("b")], [["a", "b"]]);
    const tree = recognizeBlockTree(def);
    assertTreeCovers(def, tree);
    expect(tree.origin).toBeNull();
    expect(tree.detached.map(shape)).toEqual([
      { blocks: ["a", "b"], exit: "stop noEdge" },
    ]);
  });
});
