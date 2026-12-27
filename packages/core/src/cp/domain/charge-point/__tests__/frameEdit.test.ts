import { describe, expect, it } from "vitest";

import { applyFrameEdit, frameEditProblem, parsePath } from "../frameEdit";
import { wireFaultsProblem } from "../wireFaults";

describe("frameEdit", () => {
  it("parses dotted paths with array indices", () => {
    expect(parsePath("meterValue[0].sampledValue[1].value")).toEqual([
      "meterValue",
      0,
      "sampledValue",
      1,
      "value",
    ]);
    expect(parsePath("")).toBeNull();
    expect(parsePath("a..b")).toBeNull();
    expect(parsePath("a[x]")).toBeNull();
  });

  it("sets any JSON value, creating the way, and leaves the input alone", () => {
    const input = { idTagInfo: { status: "Accepted" } };
    const out = applyFrameEdit(
      input,
      { "idTagInfo.status": "Blocked", "list[1].n": 3, flag: null },
      undefined,
    );
    expect(JSON.parse(JSON.stringify(out))).toEqual({
      idTagInfo: { status: "Blocked" },
      list: [null, { n: 3 }],
      flag: null,
    });
    expect(input).toEqual({ idTagInfo: { status: "Accepted" } });
  });

  it("removes keys and array items, ignoring what is not there", () => {
    expect(
      applyFrameEdit({ a: { b: 1, c: 2 }, l: [1, 2, 3] }, undefined, [
        "a.b",
        "l[1]",
        "x.y.z",
      ]),
    ).toEqual({ a: { c: 2 }, l: [1, 3] });
  });

  it("refuses keys that reach the prototype chain and walks own properties only", () => {
    for (const path of [
      "__proto__.x",
      "a.__proto__.x",
      "constructor.prototype.x",
      "a.prototype",
      "l[0].constructor",
    ]) {
      expect(parsePath(path)).toBeNull();
      expect(frameEditProblem({ [path]: 1 }, undefined)).toMatch(/not a path/);
      expect(frameEditProblem(undefined, [path])).toMatch(/not a path/);
    }
    // Names that merely contain such a word stay valid.
    expect(parsePath("constructorName.protoType")).not.toBeNull();
    const before = Object.keys(Object.prototype).length;
    applyFrameEdit({}, { "a.b": 1 }, ["toString.x", "hasOwnProperty"]);
    expect(Object.keys(Object.prototype).length).toBe(before);
    expect(({} as Record<string, unknown>).b).toBeUndefined();
  });

  it("limits an array index to 1000", () => {
    expect(parsePath("a[1000]")).not.toBeNull();
    expect(parsePath("a[1001]")).toBeNull();
    expect(parsePath("a[999999999]")).toBeNull();
    expect(frameEditProblem({ "a[999999999]": 1 }, undefined)).toMatch(
      /not a path/,
    );
  });

  it("reports what cannot be applied", () => {
    expect(frameEditProblem(undefined, undefined)).toMatch(/needs/);
    expect(frameEditProblem({ "a..b": 1 }, undefined)).toMatch(/not a path/);
    expect(frameEditProblem(undefined, "a")).toMatch(/list of paths/);
    expect(frameEditProblem({ a: 1 }, ["b"])).toBeNull();
  });
});

describe("chargerCapabilities.faults: wire rule actions", () => {
  const when = { on: "sent:Heartbeat" };
  it("accepts the frame actions", () => {
    expect(
      wireFaultsProblem([
        { when, do: "rewrite", set: { a: 1 } },
        { when, do: "lose" },
        { when, do: "delay", forMs: 10 },
        { when, do: "duplicate", copies: 2 },
        { when, do: "sendBefore", frame: [2, "x", "Heartbeat", {}] },
        { when, do: "sendAfter", frame: '[2,"x","Heartbeat",{}]' },
      ]),
    ).toBeNull();
  });
  it.each([
    [{ when, do: "rewrite" }, /needs set/],
    [{ when, do: "lose", set: { a: 1 } }, /apply to rewrite/],
    [{ when, do: "delay" }, /forMs/],
    [{ when, do: "duplicate", copies: 0 }, /copies/],
    [{ when, do: "sendAfter" }, /needs frame/],
    [{ when, do: "lose", frame: "x" }, /sendBefore and sendAfter/],
    [{ when: { on: "dropped" }, do: "lose" }, /changes a frame/],
  ])("refuses %j", (fault, message) => {
    expect(wireFaultsProblem([fault])).toMatch(message);
  });
});
