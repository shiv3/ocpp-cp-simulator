import { afterEach, describe, expect, it, vi } from "vitest";
import { parseLogLine } from "../../application/verification/ocpp";
import { realClock } from "../clock";
import {
  Logger,
  LogLevel,
  LogType,
  setGlobalLogFormat,
  setLoggerConsole,
} from "../Logger";

describe("Logger console sink and entry bound (#1126)", () => {
  afterEach(() => setLoggerConsole(console));

  it("writes console lines to the installed sink, per level", () => {
    const sink = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      log: vi.fn(),
    };
    setLoggerConsole(sink);
    const logger = new Logger(LogLevel.DEBUG);
    logger.info("a");
    logger.error("b");
    expect(sink.info).toHaveBeenCalledTimes(1);
    expect(sink.error).toHaveBeenCalledTimes(1);
    expect(sink.warn).not.toHaveBeenCalled();
  });

  it("keeps every entry by default", () => {
    setLoggerConsole({
      debug() {},
      info() {},
      warn() {},
      error() {},
      log() {},
    });
    const logger = new Logger(LogLevel.INFO);
    for (let i = 0; i < 5; i++) logger.info(`m${i}`);
    expect(logger.getLogEntries()).toHaveLength(5);
  });

  it("setMaxEntries keeps the newest N and 0 keeps none", () => {
    setLoggerConsole({
      debug() {},
      info() {},
      warn() {},
      error() {},
      log() {},
    });
    const logger = new Logger(LogLevel.INFO);
    const seen: string[] = [];
    logger.loggingCallback = (e) => seen.push(e.message);
    logger.setMaxEntries(2);
    for (let i = 0; i < 5; i++) logger.info(`m${i}`);
    expect(logger.getLogEntries().map((e) => e.message)).toEqual(["m3", "m4"]);
    logger.setMaxEntries(0);
    expect(logger.getLogEntries()).toEqual([]);
    logger.info("later");
    expect(logger.getLogEntries()).toEqual([]);
    // Subscribers still see every entry.
    expect(seen).toHaveLength(6);
  });
});

describe("console lines on a simulated clock (#1739)", () => {
  afterEach(() => {
    setLoggerConsole(console);
    setGlobalLogFormat("plain");
    vi.useRealTimers();
  });

  const ORIGIN = Date.parse("2031-02-03T04:00:00.000Z");
  const FRAME = 'Sent: [2,"1","Heartbeat",{}]';

  function lineOf(clock: { now(): number } | null): [string, Logger] {
    const lines: string[] = [];
    const sink = (line: string) => void lines.push(line);
    setLoggerConsole({
      debug: sink,
      info: sink,
      warn: sink,
      error: sink,
      log: sink,
    });
    const logger = new Logger();
    if (clock) logger.setClock(clock);
    logger.info(FRAME, LogType.WEBSOCKET);
    return [lines[0]!, logger];
  }

  it("marks a plain line, and the line still parses as a frame", () => {
    const [line, logger] = lineOf({ now: () => ORIGIN });
    expect(line).toBe(
      `[2031-02-03T04:00:00.000Z sim] [INFO] [WebSocket] ${FRAME}`,
    );
    expect(parseLogLine(line)).toMatchObject({
      action: "Heartbeat",
      timestamp: "2031-02-03T04:00:00.000Z",
    });
    // Only station lines are in here, so there is nothing to tell apart.
    expect(logger.getLogs()).toEqual([
      `[2031-02-03T04:00:00.000Z] [INFO] [WebSocket] ${FRAME}`,
    ]);
  });

  it("marks a JSON line with a field", () => {
    setGlobalLogFormat("json");
    expect(JSON.parse(lineOf({ now: () => ORIGIN })[0])).toEqual({
      timestamp: "2031-02-03T04:00:00.000Z",
      level: "INFO",
      type: "WebSocket",
      message: FRAME,
      clock: "simulated",
    });
  });

  it.each([null, realClock])(
    "leaves both formats alone on the platform clock",
    (clock) => {
      vi.useFakeTimers({ now: ORIGIN });
      expect(lineOf(clock)[0]).toBe(
        `[2031-02-03T04:00:00.000Z] [INFO] [WebSocket] ${FRAME}`,
      );
      setGlobalLogFormat("json");
      expect(Object.keys(JSON.parse(lineOf(clock)[0]) as object)).toEqual([
        "timestamp",
        "level",
        "type",
        "message",
      ]);
    },
  );
});
