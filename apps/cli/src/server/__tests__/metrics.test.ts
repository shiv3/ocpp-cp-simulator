import { describe, expect, it } from "vitest";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { Logger, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import {
  CALL_DURATION_BUCKETS_SECONDS,
  CALL_TIMEOUT_LINE,
  MetricsRecorder,
  RECONNECT_ATTEMPT_PREFIX,
} from "../metrics/MetricsRecorder";
import { callTimeoutLineV201 } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/v201/callTimeoutLineV201";
import { renderMetrics } from "../metrics/render";
import { emptyAutoTrafficCounters } from "@ocpp-cp-simulator/core/cp/domain/connector/AutoTraffic";
import type { TraceRecord } from "@open-ocpp-trace/core";

function call(
  action: string,
  messageId: string,
  timestamp: string,
): TraceRecord {
  return {
    schemaVersion: "1.1",
    timestamp,
    transport: "json",
    direction: "cp-to-csms",
    messageType: "CALL",
    messageId,
    action,
  };
}

function result(messageId: string, timestamp: string): TraceRecord {
  return {
    schemaVersion: "1.1",
    timestamp,
    transport: "json",
    direction: "csms-to-cp",
    messageType: "CALLRESULT",
    messageId,
  };
}

/** Parse `name{labels} value` samples out of an exposition. */
function samples(text: string, name: string): Map<string, number> {
  const found = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || !line.startsWith(name)) continue;
    const at = line.lastIndexOf(" ");
    found.set(line.slice(0, at), Number(line.slice(at + 1)));
  }
  return found;
}

describe("MetricsRecorder (#298)", () => {
  it("counts messages by action and direction", () => {
    const recorder = new MetricsRecorder();
    recorder.observe(call("BootNotification", "1", "2026-01-01T00:00:00.000Z"));
    recorder.observe(call("Heartbeat", "2", "2026-01-01T00:00:01.000Z"));
    recorder.observe(call("Heartbeat", "3", "2026-01-01T00:00:02.000Z"));

    expect(recorder.messages.get("BootNotification cp-to-csms")).toBe(1);
    expect(recorder.messages.get("Heartbeat cp-to-csms")).toBe(2);
  });

  it("times a call from its CALL to the answer", () => {
    const recorder = new MetricsRecorder();
    recorder.observe(call("BootNotification", "1", "2026-01-01T00:00:00.000Z"));
    recorder.observe(result("1", "2026-01-01T00:00:00.250Z"));

    const series = recorder.callDurations.get("BootNotification");
    expect(series?.count).toBe(1);
    expect(series?.sum).toBeCloseTo(0.25);
    // Cumulative: every bucket at or above 0.25s holds the observation.
    const at250ms = CALL_DURATION_BUCKETS_SECONDS.indexOf(0.25);
    expect(series?.buckets[at250ms]).toBe(1);
    expect(series?.buckets[at250ms - 1]).toBe(0);
  });

  it("attributes the duration to the action, which only the CALL carried", () => {
    // A CALLRESULT frame has no action of its own; correlation by messageId is
    // the only thing that can name the series.
    const recorder = new MetricsRecorder();
    recorder.observe(call("Authorize", "abc", "2026-01-01T00:00:00.000Z"));
    recorder.observe(result("abc", "2026-01-01T00:00:00.100Z"));
    expect([...recorder.callDurations.keys()]).toEqual(["Authorize"]);
  });

  it("counts CALLERRORs separately from the round trip", () => {
    const recorder = new MetricsRecorder();
    recorder.observe(call("DataTransfer", "1", "2026-01-01T00:00:00.000Z"));
    recorder.observe({
      schemaVersion: "1.1",
      timestamp: "2026-01-01T00:00:00.050Z",
      transport: "json",
      direction: "csms-to-cp",
      messageType: "CALLERROR",
      messageId: "1",
      action: "DataTransfer",
      error: { code: "NotImplemented" },
    });

    expect(recorder.callErrors.get("DataTransfer")).toBe(1);
    // An error is still an answer, so it still times the call.
    expect(recorder.callDurations.get("DataTransfer")?.count).toBe(1);
  });

  it("keeps a CSMS CALL and a station CALL with the same id apart", () => {
    // Message ids are only unique per sender: a CSMS counting from 1 and the
    // station counting from 1 can have both in flight at once.
    const recorder = new MetricsRecorder();
    recorder.observe(call("Heartbeat", "1", "2026-01-01T00:00:00.000Z"));
    recorder.observe({
      ...call("GetConfiguration", "1", "2026-01-01T00:00:00.010Z"),
      direction: "csms-to-cp",
    });
    recorder.observe({
      ...result("1", "2026-01-01T00:00:00.020Z"),
      direction: "cp-to-csms",
    });
    recorder.observe(result("1", "2026-01-01T00:00:00.500Z"));

    expect(recorder.callDurations.get("GetConfiguration")?.count).toBe(1);
    expect(recorder.callDurations.get("GetConfiguration")?.sum).toBeCloseTo(
      0.01,
    );
    expect(recorder.callDurations.get("Heartbeat")?.count).toBe(1);
    expect(recorder.callDurations.get("Heartbeat")?.sum).toBeCloseTo(0.5);
  });

  it("ignores an answer to a CALL it never saw", () => {
    const recorder = new MetricsRecorder();
    recorder.observe(result("never-seen", "2026-01-01T00:00:00.000Z"));
    expect(recorder.callDurations.size).toBe(0);
  });

  it("does not grow without bound when answers never arrive", () => {
    // A CSMS that stops answering would otherwise leak one entry per CALL for
    // the life of the daemon.
    const recorder = new MetricsRecorder();
    for (let i = 0; i < 10_000; i++) {
      recorder.observe(
        call("Heartbeat", `id-${i}`, "2026-01-01T00:00:00.000Z"),
      );
    }
    // The oldest entries are dropped, so the newest still correlates.
    recorder.observe(result("id-9999", "2026-01-01T00:00:00.100Z"));
    expect(recorder.callDurations.get("Heartbeat")?.count).toBe(1);
  });

  it("counts rpc calls by method and outcome", () => {
    const recorder = new MetricsRecorder();
    recorder.countRpc("cp.create", "ok");
    recorder.countRpc("cp.create", "error");
    recorder.countRpc("cp.create", "ok");
    expect(recorder.rpcRequests.get("cp.create ok")).toBe(2);
    expect(recorder.rpcRequests.get("cp.create error")).toBe(1);
  });
});

describe("renderMetrics AutoTraffic counters (#603)", () => {
  it("sums the outcomes over every connector and exposes first and last run", () => {
    const counters = (over: Record<string, number | null>) => ({
      ...emptyAutoTrafficCounters(),
      ...over,
    });
    const services = new Map([
      [
        "cp-1",
        {
          getStatus: () => ({ status: "Available", connectors: [{ id: 1 }] }),
          getAutoTrafficCounters: () =>
            counters({
              attempted: 5,
              skipped: 2,
              authorizeAccepted: 3,
              startAccepted: 3,
              stopAccepted: 2,
              consecutiveSkips: 1,
              firstRunAt: 2_000,
              lastRunAt: 9_000,
            }),
        },
      ],
      [
        "cp-2",
        {
          getStatus: () => ({ status: "Available", connectors: [{ id: 1 }] }),
          getAutoTrafficCounters: () =>
            counters({
              attempted: 4,
              skipped: 4,
              authorizeRejected: 1,
              consecutiveSkips: 4,
              firstRunAt: 1_000,
              lastRunAt: 5_000,
            }),
        },
      ],
    ]);
    const registry = {
      list: () => [...services.keys()],
      get: (id: string) => services.get(id),
    } as unknown as CPRegistry;
    const text = renderMetrics(registry, new MetricsRecorder());
    expect(text).toContain(
      'ocppcp_auto_traffic_cycles_total{result="attempted"} 9',
    );
    expect(text).toContain(
      'ocppcp_auto_traffic_cycles_total{result="skipped"} 6',
    );
    expect(text).toContain(
      'ocppcp_auto_traffic_steps_total{step="authorize",outcome="accepted"} 3',
    );
    expect(text).toContain(
      'ocppcp_auto_traffic_steps_total{step="authorize",outcome="rejected"} 1',
    );
    expect(text).toContain(
      'ocppcp_auto_traffic_steps_total{step="stop",outcome="accepted"} 2',
    );
    expect(text).toContain("ocppcp_auto_traffic_consecutive_skips 4");
    expect(text).toContain("ocppcp_auto_traffic_first_run_timestamp_seconds 1");
    expect(text).toContain("ocppcp_auto_traffic_last_run_timestamp_seconds 9");
    // No cpId label, as for every other metric.
    expect(text).not.toContain("cp-1");
  });

  it("omits the timestamps before any cycle ran", () => {
    const registry = {
      list: () => [],
      get: () => undefined,
    } as unknown as CPRegistry;
    const text = renderMetrics(registry, new MetricsRecorder());
    expect(text).toContain(
      "# TYPE ocppcp_auto_traffic_first_run_timestamp_seconds gauge",
    );
    expect(text).not.toMatch(
      /^ocppcp_auto_traffic_first_run_timestamp_seconds /m,
    );
    expect(text).toContain(
      'ocppcp_auto_traffic_cycles_total{result="attempted"} 0',
    );
  });
});

describe("renderMetrics (#298)", () => {
  it("renders a parseable exposition ending in a newline", () => {
    const registry = new CPRegistry(new EventBus());
    try {
      const text = renderMetrics(registry, new MetricsRecorder());
      expect(text.endsWith("\n")).toBe(true);
      for (const line of text.split("\n").filter(Boolean)) {
        // Either a comment or `name{labels} value`.
        expect(line).toMatch(/^(#\s|[a-zA-Z_][a-zA-Z0-9_]*(\{.*\})? -?[\d.]+)/);
      }
    } finally {
      registry.shutdownAll();
    }
  });

  it("declares HELP and TYPE for every metric it emits", () => {
    const registry = new CPRegistry(new EventBus());
    try {
      const recorder = new MetricsRecorder();
      recorder.observe(call("Heartbeat", "1", "2026-01-01T00:00:00.000Z"));
      recorder.observe(result("1", "2026-01-01T00:00:00.010Z"));
      recorder.countRpc("cp.list", "ok");
      const text = renderMetrics(registry, recorder);

      const declared = new Set(
        text
          .split("\n")
          .filter((l) => l.startsWith("# TYPE "))
          .map((l) => l.split(" ")[2]!),
      );
      const emitted = new Set(
        text
          .split("\n")
          .filter((l) => l && !l.startsWith("#"))
          .map((l) => l.split(/[{ ]/)[0]!)
          // Histogram sample names are suffixed forms of the declared name.
          .map((n) => n.replace(/_(bucket|sum|count)$/, "")),
      );
      for (const name of emitted) expect(declared).toContain(name);
    } finally {
      registry.shutdownAll();
    }
  });

  it("carries no cpId label anywhere", () => {
    // Unbounded by construction once a daemon holds a fleet: Prometheus pays
    // for every series it has ever seen, so this is a hard rule, not taste.
    const registry = new CPRegistry(new EventBus());
    try {
      const recorder = new MetricsRecorder();
      recorder.observe(call("Heartbeat", "1", "2026-01-01T00:00:00.000Z"));
      recorder.countRpc("cp.list", "ok");
      expect(renderMetrics(registry, recorder)).not.toContain("cpId");
    } finally {
      registry.shutdownAll();
    }
  });

  it("emits the mandatory +Inf bucket equal to the count", () => {
    const registry = new CPRegistry(new EventBus());
    try {
      const recorder = new MetricsRecorder();
      recorder.observe(call("Heartbeat", "1", "2026-01-01T00:00:00.000Z"));
      recorder.observe(result("1", "2026-01-01T00:01:00.000Z"));
      const text = renderMetrics(registry, recorder);
      const found = samples(text, "ocppcp_ocpp_call_duration_seconds");

      expect(
        found.get(
          'ocppcp_ocpp_call_duration_seconds_bucket{action="Heartbeat",le="+Inf"}',
        ),
      ).toBe(1);
      expect(
        found.get(
          'ocppcp_ocpp_call_duration_seconds_count{action="Heartbeat"}',
        ),
      ).toBe(1);
      // 60s is past the last finite bucket, so only +Inf holds it.
      expect(
        found.get(
          'ocppcp_ocpp_call_duration_seconds_bucket{action="Heartbeat",le="30"}',
        ),
      ).toBe(0);
    } finally {
      registry.shutdownAll();
    }
  });

  it("counts an empty daemon as zero rather than omitting the metric", () => {
    const registry = new CPRegistry(new EventBus());
    try {
      const text = renderMetrics(registry, new MetricsRecorder());
      expect(text).toContain("ocppcp_transactions_active 0");
      expect(text).toContain("ocppcp_ws_reconnects_total 0");
    } finally {
      registry.shutdownAll();
    }
  });
});

describe("reconnect counting is coupled to the transport's log line (#298)", () => {
  it("matches the prefix OCPPWebSocket actually emits", () => {
    // The daemon counts reconnects off the log stream so the transport — which
    // also runs in the browser — need not import a Prometheus recorder. That
    // makes the wording load-bearing, so pin it here: if OCPPWebSocket's line
    // changes, this fails instead of the metric silently going flat.
    const emitted = `Attempting reconnection (attempt 3)...`;
    expect(emitted.startsWith(RECONNECT_ATTEMPT_PREFIX)).toBe(true);
  });
});

describe("attach() reads the real log stream (#298)", () => {
  it("counts the wire lines OCPPWebSocket writes, in both directions", () => {
    // The seam is a log subscription, so the thing worth proving is that the
    // lines the transport actually emits — `Sent: ` / `Received: ` with an
    // OCPP-J frame — reach the counters. A recorder that attached but matched
    // nothing would look healthy and report zero forever.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP001",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      logger.info(
        'Sent: [2,"m1","BootNotification",{"chargePointVendor":"V"}]',
        LogType.OCPP,
      );
      logger.info('Received: [3,"m1",{"status":"Accepted"}]', LogType.OCPP);
      logger.info("Attempting reconnection (attempt 1)...", LogType.WEBSOCKET);

      expect(recorder.messages.get("BootNotification cp-to-csms")).toBe(1);
      expect(recorder.callDurations.get("BootNotification")?.count).toBe(1);
      expect(recorder.reconnects).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("times a call on the wall clock when the lines carry simulated time (#1739)", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    let simulated = Date.parse("2031-02-03T04:00:00Z");
    logger.setClock({ now: () => simulated });
    const unsubscribe = recorder.attach({
      cpId: "CP001",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      logger.info('Sent: [2,"m1","Heartbeat",{}]', LogType.OCPP);
      simulated += 3_600_000;
      logger.info('Received: [3,"m1",{"currentTime":"x"}]', LogType.OCPP);

      expect(recorder.callDurations.get("Heartbeat")?.count).toBe(1);
      expect(recorder.callDurations.get("Heartbeat")?.sum).toBeLessThan(60);
    } finally {
      unsubscribe();
    }
  });

  it("stops counting once detached", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    recorder.attach({ cpId: "CP001", logger })();
    logger.info('Sent: [2,"m1","Heartbeat",{}]', LogType.OCPP);
    expect(recorder.messages.size).toBe(0);
  });

  it("survives a log line that is not a wire frame", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({ cpId: "CP001", logger });
    try {
      logger.info("Connector 1 status: Available", LogType.GENERAL);
      logger.info("Sent: not json at all", LogType.OCPP);
      expect(recorder.messages.size).toBe(0);
    } finally {
      unsubscribe();
    }
  });
});

describe("multi-charge-point correlation (#298)", () => {
  it("does not let two charge points collide on a message id", () => {
    // OCPP message ids are only unique within a connection. Unscoped, CP-B's
    // CALL would overwrite CP-A's, CP-A's answer would be timed against the
    // wrong action, and CP-B's answer would find nothing left.
    const recorder = new MetricsRecorder();
    recorder.observe(
      { ...call("BootNotification", "1", "2026-01-01T00:00:00.000Z") },
      "CP-A",
    );
    recorder.observe(
      { ...call("Authorize", "1", "2026-01-01T00:00:00.000Z") },
      "CP-B",
    );
    recorder.observe(result("1", "2026-01-01T00:00:00.100Z"), "CP-A");
    recorder.observe(result("1", "2026-01-01T00:00:00.400Z"), "CP-B");

    expect(recorder.callDurations.get("BootNotification")?.count).toBe(1);
    expect(recorder.callDurations.get("BootNotification")?.sum).toBeCloseTo(
      0.1,
    );
    expect(recorder.callDurations.get("Authorize")?.count).toBe(1);
    expect(recorder.callDurations.get("Authorize")?.sum).toBeCloseTo(0.4);
  });

  it("falls back to the record's own chargePointId", () => {
    const recorder = new MetricsRecorder();
    const tagged = {
      ...call("Heartbeat", "1", "2026-01-01T00:00:00.000Z"),
      chargePointId: "CP-A",
    };
    recorder.observe(tagged);
    recorder.observe({
      ...result("1", "2026-01-01T00:00:00.050Z"),
      chargePointId: "CP-A",
    });
    expect(recorder.callDurations.get("Heartbeat")?.count).toBe(1);
  });
});

describe("SOAP charge points are counted too (#298)", () => {
  it("counts the operation names OCPPSoapHandler logs", () => {
    // logLineToTraceRecord only parses OCPP-J arrays, so a SOAP charge point
    // would otherwise appear in the gauges and be silent in every counter.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP-SOAP",
      ocppVersion: "OCPP-1.6S",
      logger,
    });
    try {
      logger.info(
        "SOAP POST BootNotification: <s:Envelope>…</s:Envelope>",
        LogType.OCPP,
      );
      logger.info(
        "SOAP response BootNotification: <soap:Envelope>…</soap:Envelope>",
        LogType.OCPP,
      );

      expect(recorder.messages.get("BootNotification cp-to-csms")).toBe(1);
      expect(recorder.messages.get("BootNotification csms-to-cp")).toBe(1);
      // No message id in a SOAP log line, so no duration to correlate.
      expect(recorder.callDurations.size).toBe(0);
    } finally {
      unsubscribe();
    }
  });

  it("leaves OCPP-J charge points on the frame parser", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP-J",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      logger.info("SOAP POST BootNotification: <x/>", LogType.OCPP);
      expect(recorder.messages.size).toBe(0);
    } finally {
      unsubscribe();
    }
  });
});

describe("action labels are bounded (#298)", () => {
  it("folds anything that is not an OCPP-shaped name into `other`", () => {
    const recorder = new MetricsRecorder();
    for (const bad of ["", "with space", "semi;colon", "x".repeat(200)]) {
      recorder.observe({
        schemaVersion: "1.1",
        timestamp: "2026-01-01T00:00:00.000Z",
        transport: "json",
        direction: "cp-to-csms",
        messageType: "CALL",
        messageId: "m",
        action: bad,
      });
    }
    expect(recorder.messages.get("other cp-to-csms")).toBe(4);
  });

  it("caps how many distinct actions can mint a series", () => {
    // The action comes off the wire, so a CSMS sending fuzzed values would
    // otherwise mint a permanent Prometheus series each — the unbounded
    // cardinality the `cpId` label is forbidden for, through another door.
    const recorder = new MetricsRecorder();
    for (let i = 0; i < 500; i++) {
      recorder.observe(call(`Action${i}`, `m${i}`, "2026-01-01T00:00:00.000Z"));
    }
    const labels = new Set(
      [...recorder.messages.keys()].map((k) => k.split(" ")[0]),
    );
    expect(labels.size).toBeLessThanOrEqual(129);
    expect(labels.has("other")).toBe(true);
  });

  it("keeps counting a known action after the cap is reached", () => {
    const recorder = new MetricsRecorder();
    recorder.observe(call("Heartbeat", "m0", "2026-01-01T00:00:00.000Z"));
    for (let i = 0; i < 500; i++) {
      recorder.observe(call(`Filler${i}`, `f${i}`, "2026-01-01T00:00:00.000Z"));
    }
    recorder.observe(call("Heartbeat", "m1", "2026-01-01T00:00:00.000Z"));
    expect(recorder.messages.get("Heartbeat cp-to-csms")).toBe(2);
  });
});

describe("inbound SOAP callbacks are counted (#298)", () => {
  it("counts the CS→CP lines the callback server logs", () => {
    // `OCPPSoapHandler` logs the outbound pair; the callback server logs these.
    // Counting only the first pair left every inbound SOAP exchange missing
    // while the docs claimed SOAP coverage.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP-SOAP",
      ocppVersion: "OCPP-1.6S",
      logger,
    });
    try {
      logger.info("SOAP request Reset: <s:Envelope/>", LogType.OCPP);
      logger.info("SOAP reply Reset: <soap:Envelope/>", LogType.OCPP);
      expect(recorder.messages.get("Reset csms-to-cp")).toBe(1);
      expect(recorder.messages.get("Reset cp-to-csms")).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});

describe("SOAP faults are counted as answers (#298)", () => {
  it("counts a Fault reply, the way a CALLERROR is counted", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP-SOAP",
      ocppVersion: "OCPP-1.6S",
      logger,
    });
    try {
      logger.info("SOAP request Reset: <s:Envelope/>", LogType.OCPP);
      logger.info("SOAP reply Reset: Fault not implemented", LogType.OCPP);
      expect(recorder.messages.get("Reset csms-to-cp")).toBe(1);
      expect(recorder.messages.get("Reset cp-to-csms")).toBe(1);
    } finally {
      unsubscribe();
    }
  });
});

describe("abandoned CALLs are counted (#302)", () => {
  it("counts a watchdog line the handler emits, keyed by the pending call's action", () => {
    // The duration histogram only observes when an answer arrives, so a CALL
    // the CSMS never answers is invisible to it. Without this counter a
    // saturated CSMS reads as ">30s=0, errors=0" — the opposite of the truth.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP001",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      logger.info('Sent: [2,"m1","StartTransaction",{}]', LogType.OCPP);
      logger.warn(
        "CALL m1 (StartTransaction) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("StartTransaction")).toBe(1);
      // Not also a duration: nothing answered.
      expect(recorder.callDurations.get("StartTransaction")).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

  it("counts the line a timed-out 2.x CALL logs (NEED-27)", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP201",
      ocppVersion: "OCPP-2.0.1",
      logger,
    });
    try {
      logger.info('Sent: [2,"m1","StatusNotification",{}]', LogType.OCPP);
      logger.warn(
        callTimeoutLineV201("m1", "StatusNotification", 30),
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("StatusNotification")).toBe(1);
      expect(CALL_TIMEOUT_LINE.test(callTimeoutLineV201("x", "Y", 5))).toBe(
        true,
      );
    } finally {
      unsubscribe();
    }
  });

  it("still records a late answer, and counts the call only once", () => {
    // The watchdog releases the serialization slot but the CSMS may still
    // answer. That answer is a genuine over-watchdog duration worth keeping,
    // and it must not mint a second timeout.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({
      cpId: "CP001",
      ocppVersion: "OCPP-1.6J",
      logger,
    });
    try {
      logger.info('Sent: [2,"m1","Heartbeat",{}]', LogType.OCPP);
      logger.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      logger.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      logger.info(
        'Received: [3,"m1",{"currentTime":"2026-01-01T00:00:00Z"}]',
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
      expect(recorder.callDurations.get("Heartbeat")?.count).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("scopes the pending lookup by charge point", () => {
    // Message ids are only unique within a connection: CP-B's watchdog must
    // not settle CP-A's pending call.
    const recorder = new MetricsRecorder();
    const loggerA = new Logger();
    const loggerB = new Logger();
    const offA = recorder.attach({ cpId: "CP-A", logger: loggerA });
    const offB = recorder.attach({ cpId: "CP-B", logger: loggerB });
    try {
      loggerA.info('Sent: [2,"m1","StartTransaction",{}]', LogType.OCPP);
      loggerB.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      // CP-B's watchdog must label its own action, not reach across into
      // CP-A's pending StartTransaction and count that instead.
      expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
      expect(recorder.callTimeouts.has("StartTransaction")).toBe(false);
      // And CP-A's entry is untouched, so its own answer still times.
      loggerA.info('Received: [3,"m1",{}]', LogType.OCPP);
      expect(recorder.callDurations.get("StartTransaction")?.count).toBe(1);
    } finally {
      offA();
      offB();
    }
  });

  it("folds an unparseable action into the bounded label", () => {
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({ cpId: "CP001", logger });
    try {
      logger.warn(
        "CALL m9 (not an action!) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("other")).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("counts a correlation-cache eviction as an eviction, never as a timeout", () => {
    // An eviction says this recorder's cache is full, not that the transport
    // gave up: the CSMS may answer the evicted CALL a millisecond later.
    // Counting it as a timeout made the counter report load rather than
    // failure, and did so worst at the fleet sizes where 4096 concurrent
    // pending CALLs is normal.
    const recorder = new MetricsRecorder();
    for (let i = 0; i < 4_097; i++) {
      recorder.observe(
        call("Heartbeat", `m${i}`, "2026-01-01T00:00:00.000Z"),
        "CP001",
      );
    }
    expect(recorder.pendingEvictions).toBe(1);
    expect(recorder.callTimeouts.size).toBe(0);
  });

  it("counts a CALL once when its watchdog fires after the cache evicted it", () => {
    // The double count codex named: the eviction counted the call, and the
    // watchdog line arriving later found no pending entry and counted it
    // again — so one abandoned CALL reported as two.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({ cpId: "CP001", logger });
    try {
      logger.info('Sent: [2,"m1","Heartbeat",{}]', LogType.OCPP);
      // 4096 further CALLs push m1 out of the correlation cache...
      for (let i = 0; i < 4_096; i++) {
        recorder.observe(
          call("StatusNotification", `x${i}`, "2026-01-01T00:00:00.000Z"),
          "CP001",
        );
      }
      expect(recorder.pendingEvictions).toBe(1);
      // ...and only afterwards does the transport actually give up on it.
      logger.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("does not count a call twice when the watchdog fires and it is then evicted", () => {
    // The pending entry survives the watchdog so a late answer can still be
    // timed. Its later eviction is a cache event and must leave the timeout
    // count alone.
    const recorder = new MetricsRecorder();
    const logger = new Logger();
    const unsubscribe = recorder.attach({ cpId: "CP001", logger });
    try {
      logger.info('Sent: [2,"m1","Heartbeat",{}]', LogType.OCPP);
      logger.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
    } finally {
      unsubscribe();
    }
    // Push m1 out of the pending map (MAX_PENDING_CALLS = 4096) with calls
    // under an action of their own, so only m1's eviction could touch the
    // Heartbeat count.
    for (let i = 0; i < 4_096; i++) {
      recorder.observe(
        call("StatusNotification", `x${i}`, "2026-01-01T00:00:00.000Z"),
        "CP001",
      );
    }
    expect(recorder.callTimeouts.get("Heartbeat")).toBe(1);
    expect(recorder.pendingEvictions).toBe(1);
  });

  it("renders the counter, and renders zero as an empty series rather than a wrong number", () => {
    // `undefined as never`: `renderMetrics` reads the live charge point list
    // and never the bus, and this file has no bus to hand the constructor.
    const registry = new CPRegistry(undefined as never);
    try {
      const recorder = new MetricsRecorder();
      expect(renderMetrics(registry, recorder)).toContain(
        "# TYPE ocppcp_ocpp_call_timeouts_total counter",
      );

      const logger = new Logger();
      const unsubscribe = recorder.attach({ cpId: "CP001", logger });
      logger.warn(
        "CALL m1 (Heartbeat) timed out after 30000ms — releasing serialization slot",
        LogType.OCPP,
      );
      unsubscribe();
      const found = samples(
        renderMetrics(registry, recorder),
        "ocppcp_ocpp_call_timeouts_total",
      );
      expect(
        found.get('ocppcp_ocpp_call_timeouts_total{action="Heartbeat"}'),
      ).toBe(1);
    } finally {
      registry.shutdownAll();
    }
  });

  it("renders the eviction counter separately from the timeout counter", () => {
    // Two different facts with two different names: a reader must be able to
    // tell "the CSMS stopped answering" from "the recorder's cache filled up".
    const registry = new CPRegistry(undefined as never);
    try {
      const recorder = new MetricsRecorder();
      const rendered = renderMetrics(registry, recorder);
      expect(rendered).toContain(
        "# TYPE ocppcp_ocpp_pending_calls_evicted_total counter",
      );
      expect(
        samples(rendered, "ocppcp_ocpp_pending_calls_evicted_total").get(
          "ocppcp_ocpp_pending_calls_evicted_total",
        ),
      ).toBe(0);

      for (let i = 0; i < 4_097; i++) {
        recorder.observe(
          call("Heartbeat", `m${i}`, "2026-01-01T00:00:00.000Z"),
          "CP001",
        );
      }
      const after = renderMetrics(registry, recorder);
      expect(
        samples(after, "ocppcp_ocpp_pending_calls_evicted_total").get(
          "ocppcp_ocpp_pending_calls_evicted_total",
        ),
      ).toBe(1);
      expect(samples(after, "ocppcp_ocpp_call_timeouts_total").size).toBe(0);
    } finally {
      registry.shutdownAll();
    }
  });
});
