// The memory link and manual clock of the test-support entry (#1086).
import { describe, expect, it } from "vitest";

import {
  ABNORMAL_CLOSURE,
  ManualClock,
  MemoryLinkClosedError,
  createMemoryLink,
  type RpcLinkCloseEvent,
} from "@ocpp-cp-simulator/ocpp-rpc/testing/index";

/** Let promise jobs run. */
const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe("ManualClock", () => {
  it("fires timers in due order, only when advanced", () => {
    const clock = new ManualClock();
    const fired: string[] = [];
    clock.setTimeout(() => fired.push("b"), 20);
    clock.setTimeout(() => fired.push("a"), 10);
    const c = clock.setTimeout(() => fired.push("c"), 15);
    clock.clearTimeout(c);
    clock.advance(9);
    expect(fired).toEqual([]);
    clock.advance(11);
    expect(fired).toEqual(["a", "b"]);
    expect(clock.now).toBe(20);
    expect(clock.pending).toBe(0);
  });

  it("fires a timer armed during advance when it falls in the window", () => {
    const clock = new ManualClock();
    const fired: number[] = [];
    clock.setTimeout(() => {
      fired.push(clock.now);
      clock.setTimeout(() => fired.push(clock.now), 5);
    }, 5);
    clock.advance(10);
    expect(fired).toEqual([5, 10]);
  });
});

describe("MemoryLink", () => {
  it("delivers in send order, never synchronously", async () => {
    const link = createMemoryLink();
    const got: string[] = [];
    link.csms.onMessage((f) => got.push(f));
    link.station.send("1");
    link.station.send("2");
    expect(got).toEqual([]);
    await settle();
    expect(got).toEqual(["1", "2"]);
  });

  it("delivers both directions", async () => {
    const link = createMemoryLink();
    const atStation: string[] = [];
    link.station.onMessage((f) => atStation.push(f));
    link.csms.onMessage((f) => link.csms.send(`echo ${f}`));
    link.station.send("x");
    await settle();
    expect(atStation).toEqual(["echo x"]);
  });

  it("holds frames in manual mode until flush or deliverNext", async () => {
    const link = createMemoryLink({ delivery: "manual" });
    const got: string[] = [];
    link.csms.onMessage((f) => got.push(f));
    link.station.send("1");
    link.station.send("2");
    await settle();
    expect(got).toEqual([]);
    expect(link.queued("station")).toBe(2);
    expect(link.deliverNext("station")).toBe(true);
    expect(got).toEqual(["1"]);
    link.flush();
    expect(got).toEqual(["1", "2"]);
    expect(link.deliverNext("station")).toBe(false);
  });

  it("delivers what listeners send during flush", () => {
    const link = createMemoryLink({ delivery: "manual" });
    const atStation: string[] = [];
    link.station.onMessage((f) => atStation.push(f));
    link.csms.onMessage((f) => link.csms.send(`re ${f}`));
    link.station.send("a");
    link.flush();
    expect(atStation).toEqual(["re a"]);
  });

  it("applies latency on the supplied clock and keeps order", async () => {
    const clock = new ManualClock();
    const link = createMemoryLink({
      clock,
      latencyMs: (frame) => (frame === "slow" ? 100 : 10),
    });
    const got: string[] = [];
    link.csms.onMessage((f) => got.push(f));
    link.station.send("slow");
    link.station.send("fast");
    clock.advance(50);
    await settle();
    expect(got).toEqual([]);
    clock.advance(50);
    expect(got).toEqual(["slow", "fast"]);
  });

  it("refuses latency without a clock", () => {
    expect(() => createMemoryLink({ latencyMs: 5 })).toThrow(/clock/);
  });

  it("drops and fails sends on request", async () => {
    const link = createMemoryLink();
    const got: string[] = [];
    link.csms.onMessage((f) => got.push(f));
    link.station.dropNext();
    link.station.send("lost");
    const boom = new Error("boom");
    link.station.failNextSend(boom);
    expect(() => link.station.send("failed")).toThrow(boom);
    link.station.send("kept");
    await settle();
    expect(got).toEqual(["kept"]);
    expect(link.dropped).toEqual([{ from: "station", frame: "lost" }]);
  });

  it("closes after the queued frames, on both ends, with the closer's code", async () => {
    const link = createMemoryLink();
    const log: string[] = [];
    link.csms.onMessage((f) => log.push(`csms got ${f}`));
    link.station.onMessage((f) => log.push(`station got ${f}`));
    const closes: Array<[string, RpcLinkCloseEvent]> = [];
    link.csms.onClose((e) => closes.push(["csms", e]));
    link.station.onClose((e) => closes.push(["station", e]));
    link.station.send("last");
    link.csms.send("reply");
    link.csms.close(4000, "bye");
    expect(link.station.isOpen).toBe(false);
    expect(() => link.station.send("late")).toThrow(MemoryLinkClosedError);
    await settle();
    expect(log).toEqual(["csms got last", "station got reply"]);
    expect(closes).toEqual([
      ["csms", { code: 4000, reason: "bye" }],
      ["station", { code: 4000, reason: "bye" }],
    ]);
    link.csms.close();
    await settle();
    expect(closes).toHaveLength(2);
  });

  it("fail() drops the queue, reports the error, then closes abnormally", async () => {
    const link = createMemoryLink();
    const log: string[] = [];
    link.csms.onMessage((f) => log.push(`msg ${f}`));
    for (const end of [link.station, link.csms]) {
      end.onError((e) => log.push(`${end.side} error ${e.message}`));
      end.onClose((e) => log.push(`${end.side} close ${e.code} ${e.reason}`));
    }
    link.station.send("in flight");
    link.fail(new Error("reset"));
    await settle();
    expect(log).toEqual([
      "station error reset",
      "csms error reset",
      `station close ${ABNORMAL_CLOSURE} reset`,
      `csms close ${ABNORMAL_CLOSURE} reset`,
    ]);
    expect(link.csms.isOpen).toBe(false);
  });

  it("clears pending latency timers on fail()", () => {
    const clock = new ManualClock();
    const link = createMemoryLink({ clock, latencyMs: 10 });
    link.station.send("x");
    expect(clock.pending).toBe(1);
    link.fail(new Error("gone"));
    expect(clock.pending).toBe(0);
  });
});
