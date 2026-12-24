import { describe, expect, it } from "vitest";
import {
  clearValues,
  currentValue,
  setDerived,
  dropVariable,
  setActual,
  setAttribute,
  variableOf,
} from "../variables";

describe("variables slice", () => {
  it("is absent until an attribute is set, and again once the last variable is dropped", () => {
    expect(dropVariable(undefined, "K")).toBeUndefined();
    const s = setAttribute(undefined, "K", "target", 5);
    expect(variableOf(s, "K")).toEqual({ target: 5 });
    expect(dropVariable(s, "K")).toBeUndefined();
  });

  it("holds the attributes of one variable together", () => {
    let s = setAttribute(undefined, "K", "target", 5);
    s = setAttribute(s, "K", "minSet", 1);
    s = setAttribute(s, "K", "maxSet", 9);
    expect(variableOf(s, "K")).toEqual({ target: 5, minSet: 1, maxSet: 9 });
    expect(variableOf(s, "other")).toBeUndefined();
  });

  it("takes any key, digits and __proto__ included, as an own key and in insertion order", () => {
    let s = setAttribute(undefined, "200", "target", 2);
    s = setAttribute(s, "100", "target", 1);
    s = setAttribute(s, "__proto__", "target", 3);
    expect(Object.keys(s?.byKey ?? {})).toEqual(["~200", "~100", "~__proto__"]);
    expect(variableOf(s, "__proto__")).toEqual({ target: 3 });
    expect(Object.getPrototypeOf(s?.byKey)).toBe(Object.prototype);
  });

  it("round trips through JSON and does not change its input", () => {
    const s = setAttribute(undefined, "K", "target", 5);
    const copy = JSON.stringify(s);
    setAttribute(s, "K", "target", 6);
    dropVariable(s, "K");
    expect(JSON.stringify(s)).toBe(copy);
    expect(JSON.parse(copy)).toEqual(s);
  });

  it("keeps the Actual value beside the other attributes and clears it alone", () => {
    let s = setAttribute(undefined, "K", "target", 5);
    s = setActual(s, "K", ["a", "b"]);
    expect(variableOf(s, "K")).toEqual({ target: 5, actual: ["a", "b"] });
    s = clearValues(s, "K");
    expect(variableOf(s, "K")).toEqual({ target: 5 });
    expect(clearValues(setActual(undefined, "K", 1), "K")).toBeUndefined();
    expect(clearValues(undefined, "K")).toBeUndefined();
    const same = setActual(undefined, "K", true);
    expect(clearValues(same, "other")).toBe(same);
  });

  it("shows a derived value over the actual one, and a change replaces it", () => {
    let s = setActual(undefined, "K", 1);
    s = setDerived(s, "K", 2);
    expect(variableOf(s, "K")).toEqual({ actual: 1, derived: 2 });
    expect(currentValue(s, "K")).toBe(2);
    s = setActual(s, "K", 3);
    expect(variableOf(s, "K")).toEqual({ actual: 3 });
    expect(currentValue(s, "K")).toBe(3);
    expect(currentValue(undefined, "K")).toBeUndefined();
    expect(clearValues(setDerived(undefined, "K", 2), "K")).toBeUndefined();
  });
});
