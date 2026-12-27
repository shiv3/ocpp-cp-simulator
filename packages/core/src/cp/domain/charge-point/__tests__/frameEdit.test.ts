import { describe, expect, it } from "vitest";

import {
  applyFrameEdit,
  formatStationTime,
  frameEditProblem,
  parsePath,
  resolveStationRefs,
  stationRefProblem,
} from "../frameEdit";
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

describe("station value references in set", () => {
  it("accepts the station roots and refuses others", () => {
    expect(
      stationRefProblem({ $from: "station.connector.1.transactionId" }),
    ).toBeNull();
    expect(
      stationRefProblem({
        $from: "station.now",
        offsetSeconds: -30,
        format: "noFraction",
        utcOffset: "+09:00",
      }),
    ).toBeNull();
    expect(
      stationRefProblem({ a: [{ $from: "station.connector.2.idTag" }] }),
    ).toBeNull();
    for (const bad of [
      { $from: "station.connector.0.idTag" },
      { $from: "station.connector.1.secret" },
      { $from: "profile.x" },
      { $from: "station.connector.1.idTag", extra: 1 },
      { $from: "station.now", format: "local" },
      { $from: "station.now", utcOffset: "9" },
      { $from: "station.now", offsetSeconds: 1e9 },
      { $from: "station.now", nope: 1 },
    ]) {
      expect(stationRefProblem(bad)).not.toBeNull();
      expect(frameEditProblem({ x: bad }, undefined)).toMatch(/set "x"/);
    }
    expect(stationRefProblem({ other: 1, $note: "x" })).toBeNull();
  });

  it("formats the station time", () => {
    const t = Date.UTC(2026, 11, 27, 0, 0, 5, 123);
    expect(formatStationTime(t, {})).toBe("2026-12-27T00:00:05.123Z");
    expect(formatStationTime(t, { format: "noFraction" })).toBe(
      "2026-12-27T00:00:05Z",
    );
    expect(formatStationTime(t, { offsetSeconds: -10 })).toBe(
      "2026-12-26T23:59:55.123Z",
    );
    expect(
      formatStationTime(t, { utcOffset: "+09:00", format: "noFraction" }),
    ).toBe("2026-12-27T09:00:05+09:00");
    expect(formatStationTime(t, { utcOffset: "-05:30" })).toBe(
      "2026-12-26T18:30:05.123-05:30",
    );
  });

  it("resolves references, null where the station has nothing", () => {
    const out = resolveStationRefs(
      {
        a: { $from: "station.connector.1.idTag" },
        b: [{ $from: "station.connector.9.idTag" }],
        c: 1,
      },
      (path) => (path.includes(".1.") ? "TAG" : undefined),
    );
    expect(out).toEqual({ a: "TAG", b: [null], c: 1 });
  });
});
