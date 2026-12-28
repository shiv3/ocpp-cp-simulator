import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "../EventEmitter";
import { Logger, LogLevel, LogType, setLoggerConsole } from "../Logger";

interface Events {
  "a.b": number;
  error: Error;
}

describe("an event nobody listened to is heard once somebody does", () => {
  const ways: Array<
    [string, (e: EventEmitter<Events>, l: (n: unknown) => void) => () => void]
  > = [
    ["on", (e, l) => e.on("a.b", l)],
    ["on with a wildcard", (e, l) => e.on("a.*", l)],
    ["on with **", (e, l) => e.on("**", l)],
    ["onAny", (e, l) => e.onAny((_event, n) => l(n))],
    [
      "on, off by the function",
      (e, l) => {
        e.on("a.b", l);
        return () => e.off("a.b", l);
      },
    ],
    [
      "on, removeAllListeners",
      (e, l) => {
        e.on("a.b", l);
        return () => e.removeAllListeners("a.b");
      },
    ],
  ];
  it.each(ways)("%s", (_name, listen) => {
    const events = new EventEmitter<Events>();
    const seen: unknown[] = [];
    events.emit("a.b", 1);
    expect(events.isHeard("a.b")).toBe(false);
    const off = listen(events, (n) => seen.push(n));
    expect(events.isHeard("a.b")).toBe(true);
    events.emit("a.b", 2);
    off();
    expect(events.isHeard("a.b")).toBe(false);
    events.emit("a.b", 3);
    listen(events, (n) => seen.push(n));
    events.emit("a.b", 4);
    expect(seen).toEqual([2, 4]);
  });

  it("once: heard until it was called", async () => {
    const events = new EventEmitter<Events>();
    const seen: number[] = [];
    events.emit("a.b", 1);
    events.once("a.b", (n) => seen.push(n));
    expect(events.isHeard("a.b")).toBe(true);
    events.emit("a.b", 2);
    expect(events.isHeard("a.b")).toBe(false);
    events.emit("a.b", 3);
    expect(seen).toEqual([2]);
    const waited = events.waitFor("a.b");
    events.emit("a.b", 4);
    expect(await waited).toBe(4);
  });

  it("a listener added by another one during the same emit", () => {
    const events = new EventEmitter<Events>();
    const seen: number[] = [];
    const off = events.on("a.b", () => {
      off();
      events.on("a.b", (n) => seen.push(n));
    });
    events.emit("a.b", 1);
    events.emit("a.b", 2);
    expect(seen).toEqual([2]);
  });

  it("reports an `error` nobody listens to", () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const events = new EventEmitter<Events>();
    events.emit("error", new Error("lost"));
    expect(report).toHaveBeenCalledTimes(1);
    report.mockRestore();
  });
});

describe("the log events of a line", () => {
  const quiet = () => {};
  beforeEach(() =>
    setLoggerConsole({
      debug: quiet,
      info: quiet,
      warn: quiet,
      error: quiet,
      log: quiet,
    }),
  );
  afterEach(() => setLoggerConsole(console));

  it("go out under all four names, in order", () => {
    const logger = new Logger(LogLevel.DEBUG);
    logger.info("before", LogType.OCPP);
    const events: string[] = [];
    logger.onAny((event, entry) => events.push(`${event} ${entry.message}`));
    logger.info("m", LogType.OCPP);
    expect(events).toEqual([
      "log.OCPP.INFO m",
      "log.OCPP m",
      "log.*.INFO m",
      "log m",
    ]);
  });

  it.each(["log", "log.*", "log.OCPP.*", "log.*.ERROR", "log.OCPP.INFO", "**"])(
    "reach a listener of %s as often as the emitter calls it",
    (pattern) => {
      // A listener of everything makes every event go to the emitter, so
      // nothing is left out for it: the reference.
      const count = (everythingHeard: boolean): string[] => {
        const logger = new Logger(LogLevel.DEBUG);
        if (everythingHeard) logger.onAny(quiet);
        const seen: string[] = [];
        const say = (): void => {
          logger.info("i", LogType.OCPP);
          logger.error("e", LogType.STATUS);
        };
        say();
        const off = logger.on(pattern, (entry) => seen.push(entry.message));
        say();
        off();
        say();
        logger.once(pattern, (entry) => seen.push(`once ${entry.message}`));
        say();
        return seen;
      };
      expect(count(false)).toEqual(count(true));
      expect(count(false).length).toBeGreaterThan(0);
    },
  );

  it("a listener of the first name adds one of the last", () => {
    const logger = new Logger(LogLevel.DEBUG);
    logger.info("before", LogType.OCPP);
    const seen: string[] = [];
    logger.once("log.OCPP.INFO", () => {
      logger.on("log", (entry) => seen.push(entry.message));
    });
    logger.info("m", LogType.OCPP);
    expect(seen).toEqual(["m"]);
  });

  it("the logging callback gets each line once, also when set by hand", () => {
    const logger = new Logger(LogLevel.DEBUG);
    const first = vi.fn();
    const second = vi.fn();
    logger.info("before");
    logger.loggingCallback = first;
    logger.info("1");
    logger.loggingCallback = second;
    logger.info("2");
    logger.loggingCallback = null;
    logger._loggingCallback = first;
    logger.info("3");
    expect(first.mock.calls.map(([e]) => e.message)).toEqual(["1", "3"]);
    expect(second.mock.calls.map(([e]) => e.message)).toEqual(["2"]);
  });
});
