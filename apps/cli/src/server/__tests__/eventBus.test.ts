import { describe, expect, it } from "vitest";

import type { CLIEvent } from "../../service";
import { EventBus, type EventEnvelope } from "../eventBus";

const evt = (n: number): CLIEvent =>
  ({
    event: "meter_value",
    data: { connectorId: 1, meterValue: n },
  }) as CLIEvent;

describe("EventBus seq (ARCH-08)", () => {
  it("numbers events per charge point from 1, independently of other charge points", () => {
    const bus = new EventBus();
    const seen: Array<[string, number]> = [];
    bus.subscribe("*", (env) => seen.push([env.cpId, env.seq]));

    bus.publish("a", evt(1));
    bus.publish("a", evt(2));
    bus.publish("b", evt(3));
    bus.publish("a", evt(4));

    expect(seen).toEqual([
      ["a", 1],
      ["a", 2],
      ["b", 1],
      ["a", 3],
    ]);
    expect(bus.lastSeq("a")).toBe(3);
    expect(bus.lastSeq("b")).toBe(1);
    expect(bus.lastSeq("never")).toBe(0);
  });

  it("hands the station scope and the * scope the same envelope", () => {
    const bus = new EventBus();
    const scoped: EventEnvelope[] = [];
    const star: EventEnvelope[] = [];
    bus.subscribe("a", (env) => scoped.push(env));
    bus.subscribe("*", (env) => star.push(env));

    bus.publish("a", evt(1));

    expect(scoped).toHaveLength(1);
    expect(star[0]).toBe(scoped[0]);
    expect(scoped[0]?.seq).toBe(1);
  });

  it("counts events nobody subscribed to", () => {
    const bus = new EventBus();
    bus.publish("a", evt(1));
    const seen: number[] = [];
    bus.subscribe("a", (env) => seen.push(env.seq));
    bus.publish("a", evt(2));
    expect(seen).toEqual([2]);
  });
});
