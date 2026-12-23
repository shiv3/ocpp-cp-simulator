import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "../EventEmitter";

interface Events {
  "connector.status": { id: number };
  "connector.meter": { id: number };
}

describe("EventEmitter: a throwing listener does not skip the others", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs every listener, in order, around a throwing middle one", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const e = new EventEmitter<Events>();
    const calls: string[] = [];
    e.on("connector.status", () => calls.push("first"));
    e.on("connector.status", () => {
      throw new Error("listener bug");
    });
    e.on("connector.*", () => calls.push("wildcard"));
    e.on("connector.status", () => calls.push("last"));
    e.onAny(() => calls.push("any"));

    e.emit("connector.status", { id: 1 });

    // EventEmitter2's order: onAny, exact listeners, then wildcard ones.
    expect(calls).toEqual(["any", "first", "last", "wildcard"]);
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain("connector.status");
  });

  it("isolates once and onAny listeners too", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const e = new EventEmitter<Events>();
    const calls: string[] = [];
    e.onAny(() => {
      throw new Error("any bug");
    });
    e.once("connector.meter", () => {
      throw new Error("once bug");
    });
    e.on("connector.meter", () => calls.push("after"));
    e.emit("connector.meter", { id: 1 });
    e.emit("connector.meter", { id: 1 });
    expect(calls).toEqual(["after", "after"]);
    expect(e.listenerCount("connector.meter")).toBe(1);
  });

  it("off and the returned unsubscribe still remove the listener", () => {
    const e = new EventEmitter<Events>();
    const calls: string[] = [];
    const a = (): void => {
      calls.push("a");
    };
    const b = (): void => {
      calls.push("b");
    };
    const any = (): void => {
      calls.push("any");
    };
    e.on("connector.status", a);
    const unsubscribe = e.on("connector.status", b);
    e.onAny(any);
    e.off("connector.status", a);
    unsubscribe();
    e.offAny(any);
    e.emit("connector.status", { id: 1 });
    expect(calls).toEqual([]);
    expect(e.hasListeners("connector.status")).toBe(false);
  });
});
