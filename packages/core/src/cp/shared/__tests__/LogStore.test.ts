import { afterEach, describe, expect, it } from "vitest";
import { Logger, LogLevel, LogType, setLogLimits } from "../Logger";
import { LogBudget, LogStore } from "../LogStore";

const line = (message: string, at = 0) => ({
  timestamp: new Date(at),
  level: LogLevel.INFO,
  type: LogType.GENERAL,
  message,
});
const texts = (store: LogStore) => store.all().map((l) => l.message);

describe("LogStore", () => {
  it("keeps the newest lines in the order they were written, whatever their time", () => {
    const store = new LogStore();
    store.setLimit(3);
    [50, 40, 30, 20, 10].forEach((at, i) => store.add(line(`${i}`, at)));
    expect(texts(store)).toEqual(["2", "3", "4"]);
    expect(store.info()).toEqual({ kept: 3, dropped: 2, cleared: false });
  });

  it("starts to count again after clear()", () => {
    const store = new LogStore();
    store.setLimit(1);
    store.add(line("a"));
    store.add(line("b"));
    store.clear();
    expect(store.info()).toEqual({ kept: 0, dropped: 0, cleared: true });
    store.add(line("c"));
    expect(texts(store)).toEqual(["c"]);
  });

  it("keeps nothing and drops nothing with the limit 0", () => {
    const store = new LogStore(new LogBudget(1));
    store.setLimit(0);
    store.add(line("a"));
    store.clear();
    expect(store.info()).toEqual({ kept: 0, dropped: 0, cleared: false });
  });

  it("holds what a plain list would, through many removals", () => {
    const store = new LogStore();
    store.setLimit(100);
    const written: string[] = [];
    for (let i = 0; i < 1_000; i++) {
      store.add(line(`${i}`));
      written.push(`${i}`);
      expect(texts(store)).toEqual(written.slice(-100));
    }
    expect(store.info().dropped).toBe(900);
  });
});

describe("LogBudget", () => {
  it("takes the oldest line of the store that holds most", () => {
    const budget = new LogBudget(6);
    const [busy, quiet] = [new LogStore(budget), new LogStore(budget)];
    quiet.add(line("q"));
    for (let i = 0; i < 9; i++) busy.add(line(`b${i}`));
    expect(texts(quiet)).toEqual(["q"]);
    expect(texts(busy)).toEqual(["b4", "b5", "b6", "b7", "b8"]);
    expect(busy.info().dropped).toBe(4);
    expect(quiet.info().dropped).toBe(0);
  });

  it("never holds more than its limit and never cuts below a fair share", () => {
    const budget = new LogBudget(200);
    const stores = Array.from({ length: 10 }, () => new LogStore(budget));
    const written = stores.map(() => 0);
    let seed = 1;
    const random = (n: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % n;
    };
    for (let step = 0; step < 5_000; step++) {
      // The low numbers write most.
      const i = Math.min(random(10), random(10));
      if (random(400) === 0) {
        stores[i]!.clear();
        written[i] = 0;
        continue;
      }
      stores[i]!.add(line(`${written[i]!++}`));
      const kept = stores.reduce((sum, s) => sum + s.size, 0);
      expect(kept).toBeLessThanOrEqual(200);
      for (const [k, s] of stores.entries()) {
        const { dropped } = s.info();
        expect(s.size + dropped).toBe(written[k]!);
        if (dropped > 0) expect(s.all()[0]?.message).toBe(`${dropped}`);
      }
    }
    for (const s of stores) {
      if (s.info().dropped > 0) expect(s.size).toBeGreaterThanOrEqual(19);
    }
  });

  it("gives back the room of a store that left", () => {
    const budget = new LogBudget(4);
    const [gone, stays] = [new LogStore(budget), new LogStore(budget)];
    for (let i = 0; i < 3; i++) gone.add(line(`g${i}`));
    gone.leaveBudget();
    gone.add(line("late"));
    for (let i = 0; i < 4; i++) stays.add(line(`s${i}`));
    expect(texts(gone)).toEqual(["g0", "g1", "g2", "late"]);
    expect(texts(stays)).toEqual(["s0", "s1", "s2", "s3"]);
  });
});

describe("setLogLimits", () => {
  afterEach(() => setLogLimits({ perStation: 0, total: 0 }));

  it("holds for the loggers made after it; 0 is no limit", () => {
    const write = (logger: Logger) => {
      for (let i = 0; i < 5; i++) logger.info(`${i}`);
      return logger.storeInfo();
    };
    setLogLimits({ perStation: 3, total: 4 });
    const first = new Logger();
    expect(write(first)).toMatchObject({ kept: 3, dropped: 2 });
    expect(write(new Logger())).toMatchObject({ kept: 2, dropped: 3 });
    expect(first.storeInfo()).toMatchObject({ kept: 2, dropped: 3 });
    setLogLimits({ perStation: 0, total: 0 });
    expect(write(new Logger())).toMatchObject({ kept: 5, dropped: 0 });
  });
});
