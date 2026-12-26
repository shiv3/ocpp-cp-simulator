/**
 * `--trace-output` of `trace replay`: the replay's own traffic as trace v1.1
 * records, written the way `--trace-output` of a station run writes them (the
 * same log-line adapter and correlator), so the recording and the replay can
 * be diffed.
 */
import * as fs from "node:fs";
import { loadTraceFeature } from "../trace/loadTraceFeature";

export interface ReplayTraceWriter {
  frame(
    direction: "cp-to-csms" | "csms-to-cp",
    text: string,
    atMs: number,
  ): void;
}

/**
 * True when both paths name the same file: the same path, a symlink or a hard
 * link to it. A path that does not exist (yet) is not the same as anything.
 */
export function isSameFile(a: string, b: string): boolean {
  try {
    const x = fs.statSync(a);
    const y = fs.statSync(b);
    return x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

export async function openReplayTraceWriter(
  filePath: string,
  chargePointId: string,
  ocppVersion: string,
): Promise<ReplayTraceWriter> {
  const { logLineToTraceRecord, TraceCorrelator, serializeRecord } =
    await loadTraceFeature("--trace-output", async () => {
      const [adapter, correlator, jsonl] = await Promise.all([
        import("@ocpp-cp-simulator/trace/logEntryToTrace"),
        import("@ocpp-cp-simulator/trace/TraceCorrelator"),
        import("@open-ocpp-trace/jsonl/writer"),
      ]);
      return {
        logLineToTraceRecord: adapter.logLineToTraceRecord,
        TraceCorrelator: correlator.TraceCorrelator,
        serializeRecord: jsonl.serializeRecord,
      };
    });
  // Touch the file now: a bad path fails before the connection is opened.
  fs.writeFileSync(filePath, "");
  const correlator = new TraceCorrelator();
  return {
    frame(direction, text, atMs) {
      const record = logLineToTraceRecord(
        {
          timestamp: new Date(atMs).toISOString(),
          message: `${direction === "cp-to-csms" ? "Sent" : "Received"}: ${text}`,
          cpId: chargePointId,
        },
        { ocppVersion, chargePointId },
      );
      if (!record) return;
      correlator.observe(record);
      fs.appendFileSync(filePath, serializeRecord(record));
    },
  };
}
