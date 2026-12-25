import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { EventBus, type EventEnvelope } from "../eventBus";

const evt = (name = "connected") => ({ event: name, data: {} }) as never;

describe("EventBus seq (--event-seq)", () => {
  it("without the option the envelope has no seq key at all", () => {
    const bus = new EventBus();
    const got: EventEnvelope[] = [];
    bus.subscribe("*", (e) => got.push(e));
    bus.publish("CP1", evt());
    bus.publish("CP1", evt());
    expect(Object.keys(got[0]!)).toEqual(["cpId", "evt"]);
    expect(JSON.stringify(got[1])).toBe(
      JSON.stringify({ cpId: "CP1", evt: evt() }),
    );
  });

  it("with the option each charge point counts from 1", () => {
    const bus = new EventBus({ seq: true });
    const got: EventEnvelope[] = [];
    bus.subscribe("*", (e) => got.push(e));
    bus.publish("CP1", evt());
    bus.publish("CP2", evt());
    bus.publish("CP1", evt());
    expect(got.map((e) => `${e.cpId}:${e.seq}`)).toEqual([
      "CP1:1",
      "CP2:1",
      "CP1:2",
    ]);
  });
});

describe("EventBus", () => {
  it("delivers an event to the subscribers of its charge point and of *", () => {
    const bus = new EventBus();
    const cp1: EventEnvelope[] = [];
    const all: EventEnvelope[] = [];
    const cp2: EventEnvelope[] = [];
    bus.subscribe("CP1", (e) => cp1.push(e));
    bus.subscribe("*", (e) => all.push(e));
    bus.subscribe("CP2", (e) => cp2.push(e));
    bus.publish("CP1", evt());
    expect(cp1).toHaveLength(1);
    expect(all).toHaveLength(1);
    expect(cp2).toHaveLength(0);
    expect(all[0]).toEqual({ cpId: "CP1", evt: evt() });
  });

  it("an event for a charge point nobody listens to still reaches *", () => {
    const bus = new EventBus();
    const all: string[] = [];
    bus.subscribe("*", (e) => all.push(e.cpId));
    bus.publish("ghost", evt());
    expect(all).toEqual(["ghost"]);
  });

  it("publishing with no subscriber at all is harmless", () => {
    expect(() => new EventBus().publish("CP1", evt())).not.toThrow();
  });

  it("the same function subscribed twice to one scope receives an event once", () => {
    const bus = new EventBus();
    let n = 0;
    const sink = () => void n++;
    bus.subscribe("CP1", sink);
    bus.subscribe("CP1", sink);
    bus.publish("CP1", evt());
    expect(n).toBe(1);
  });

  it("unsubscribe stops delivery to that sink only, and is safe to call twice", () => {
    const bus = new EventBus();
    const a: string[] = [];
    const b: string[] = [];
    const offA = bus.subscribe("CP1", () => a.push("a"));
    bus.subscribe("CP1", () => b.push("b"));
    offA();
    offA();
    bus.publish("CP1", evt());
    expect(a).toEqual([]);
    expect(b).toEqual(["b"]);
  });

  it("a subscriber that unsubscribes while being called does not break the delivery", () => {
    const bus = new EventBus();
    const seen: string[] = [];
    const off = bus.subscribe("CP1", () => {
      seen.push("first");
      off();
    });
    bus.subscribe("CP1", () => seen.push("second"));
    bus.publish("CP1", evt());
    bus.publish("CP1", evt());
    expect(seen).toEqual(["first", "second", "second"]);
  });

  describe("a throwing sink", () => {
    const realWrite = process.stderr.write;
    let stderr = "";
    beforeEach(() => {
      stderr = "";
      process.stderr.write = ((chunk: unknown) => {
        stderr += String(chunk);
        return true;
      }) as typeof process.stderr.write;
    });
    afterEach(() => {
      process.stderr.write = realWrite;
    });

    it("is reported on stderr and does not stop the other sinks or the * delivery", () => {
      const bus = new EventBus();
      const seen: string[] = [];
      bus.subscribe("CP1", () => {
        throw new Error("sink broke");
      });
      bus.subscribe("CP1", () => seen.push("cp"));
      bus.subscribe("*", () => seen.push("all"));
      expect(() => bus.publish("CP1", evt())).not.toThrow();
      expect(seen).toEqual(["cp", "all"]);
      expect(stderr).toContain("[eventBus] sink error: Error: sink broke");
    });
  });
});
