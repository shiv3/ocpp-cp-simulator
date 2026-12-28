import { describe, expect, it } from "vitest";
import {
  buildSessionTimeline,
  detectFailures,
  parseOpenOcppTrace,
} from "@ocpp-debugkit/toolkit/core";
import { serializeRecord } from "@open-ocpp-trace/jsonl/writer";
import { logLinesToTrace } from "../logEntryToTrace";
import {
  UNCERTAIN_PREFIX,
  linesAreMissing,
  markUncertainFindings,
} from "../missingLogLines";

const T0 = Date.parse("2030-01-01T06:00:00Z");

/** Boot, two sessions of ten minutes with their heartbeats every five, as the
 *  log lines of a station. */
function stationLog() {
  const lines: { timestamp: string; message: string }[] = [];
  let id = 0;
  const call = (sec: number, action: string, req: object, res: object) => {
    id++;
    const at = (ms: number) => new Date(T0 + sec * 1000 + ms).toISOString();
    lines.push(
      {
        timestamp: at(0),
        message: `Sent: ${JSON.stringify([2, `${id}`, action, req])}`,
      },
      {
        timestamp: at(20),
        message: `Received: ${JSON.stringify([3, `${id}`, res])}`,
      },
    );
  };
  const accepted = { idTagInfo: { status: "Accepted" } };
  call(
    0,
    "BootNotification",
    { chargePointVendor: "V", chargePointModel: "M" },
    {
      status: "Accepted",
      currentTime: new Date(T0).toISOString(),
      interval: 300,
    },
  );
  for (const [n, from] of [
    [1, 60],
    [2, 1260],
  ] as const) {
    const transactionId = 100 + n;
    call(from, "Authorize", { idTag: "TAG" }, accepted);
    call(
      from + 1,
      "StartTransaction",
      { connectorId: 1, idTag: "TAG", meterStart: 0, timestamp: "t" },
      { transactionId, ...accepted },
    );
    for (let m = 1; m <= 9; m++) {
      call(
        from + m * 60,
        "MeterValues",
        { connectorId: 1, transactionId, meterValue: [] },
        {},
      );
    }
    call(from + 600, "StopTransaction", { transactionId, meterStop: 9 }, {});
  }
  for (let at = 300; at < 2000; at += 300) call(at + 5, "Heartbeat", {}, {});
  return lines.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

function analyse(lines: ReturnType<typeof stationLog>) {
  const { events } = parseOpenOcppTrace(
    logLinesToTrace(lines, { chargePointId: "CP" })
      .map((r) => serializeRecord(r))
      .join(""),
  );
  const sessions = buildSessionTimeline(events);
  const failures = detectFailures(events, sessions);
  return markUncertainFindings(events, sessions, failures);
}

const codes = (failures: readonly { code: string }[]) =>
  failures.map((f) => f.code);

describe("linesAreMissing", () => {
  it("says so only when the daemon knows it", () => {
    expect(linesAreMissing(null)).toBe(false);
    expect(linesAreMissing(undefined)).toBe(false);
    expect(linesAreMissing({ dropped: null, cleared: false })).toBe(false);
    expect(linesAreMissing({ dropped: 0, cleared: false })).toBe(false);
    expect(linesAreMissing({ dropped: 1, cleared: false })).toBe(true);
    expect(linesAreMissing({ dropped: null, cleared: true })).toBe(true);
  });
});

describe("markUncertainFindings", () => {
  const log = stationLog();
  const at = (text: string, nth = 0) =>
    log.flatMap((l, i) => (l.message.includes(text) ? [i] : []))[nth]!;
  const whole = analyse(log);

  it("marks nothing the lines show themselves", () => {
    expect(codes(whole.failures)).toEqual([]);
    expect(whole.uncertain).toBe(0);
    expect(whole.cutSessions).toEqual([]);
  });

  it("a cut behind boot and Authorize: the false UNEXPECTED_START is uncertain", () => {
    const cut = analyse(log.slice(at("StartTransaction")));
    const [first] = cut.failures.filter((f) => f.code === "UNEXPECTED_START");
    expect(first?.description.startsWith(UNCERTAIN_PREFIX)).toBe(true);
    expect(cut.cutSessions).toEqual([]);
  });

  it("a cut within a session: its duration is uncertain, the next session is not", () => {
    const cut = analyse(log.slice(at("MeterValues", 6)));
    expect(cut.cutSessions.map((s) => s.transactionId)).toEqual([101]);
  });

  it("a cut just before the end: the suspicious duration is uncertain", () => {
    const cut = analyse(log.slice(at("StopTransaction", 1)));
    const short = cut.failures.filter(
      (f) => f.code === "SUSPICIOUS_SESSION_DURATION",
    );
    expect(short.length).toBeGreaterThan(0);
    for (const f of short) {
      expect(f.description.startsWith(UNCERTAIN_PREFIX)).toBe(true);
    }
  });

  it("wherever the log is cut, a finding the whole log does not have is marked", () => {
    const marked = new Set<string>();
    for (let from = 1; from < log.length; from++) {
      const cut = analyse(log.slice(from));
      const plain = cut.failures.filter(
        (f) => !f.description.startsWith(UNCERTAIN_PREFIX),
      );
      expect(codes(plain), `cut before line ${from}`).toEqual([]);
      for (const f of cut.failures) marked.add(f.code);
    }
    expect([...marked].sort()).toEqual([
      "HEARTBEAT_INTERVAL_VIOLATION",
      "SUSPICIOUS_SESSION_DURATION",
      "UNEXPECTED_START",
    ]);
  });
});
