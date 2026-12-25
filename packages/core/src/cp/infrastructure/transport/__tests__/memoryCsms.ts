// A socket-free CSMS for transport tests (#1086): the ocpp-rpc test-support
// mock CSMS on a memory link, reached through the transport's WebSocket
// constructor seam (`setOcppWebSocketConstructor`), so a real ChargePoint
// talks to it with no Bun.serve and no loopback port.
import {
  createMemoryLink,
  createMockCsms,
  memoryWebSocketConstructor,
  type MockCsms,
  type MockCsmsFrame,
  type MockCsmsOptions,
} from "@ocpp-cp-simulator/ocpp-rpc/testing/index";
import { setOcppWebSocketConstructor } from "../wsUrlWithBasic";
import type { OcppFrame } from "./mockCsms";

export interface MemoryCsms {
  /** Where a station should connect; any path below it reaches the mock. */
  readonly url: string;
  /** The mock CSMS of the first connection, once the station opened it. */
  readonly connected: Promise<MockCsms>;
  /** Put the platform WebSocket back. */
  stop(): void;
}

const URL = "ws://memory-csms.test/";

/**
 * Install a memory CSMS for the next station connection. Call `stop()` in
 * the test's `finally`.
 */
export function startMemoryCsms(
  options: Omit<MockCsmsOptions, "link">,
): MemoryCsms {
  let resolve!: (csms: MockCsms) => void;
  const connected = new Promise<MockCsms>((r) => (resolve = r));
  setOcppWebSocketConstructor(
    memoryWebSocketConstructor(() => {
      const link = createMemoryLink();
      resolve(createMockCsms({ ...options, link: link.csms }));
      return { link: link.station };
    }) as never,
  );
  return {
    url: URL,
    connected,
    stop: () => setOcppWebSocketConstructor(null),
  };
}

/** The frames the station sent that parse as JSON, as arrays: the shape
 *  `normalizeTranscript` and the golden snapshots take. */
export function receivedFrames(csms: MockCsms): OcppFrame[] {
  const out: OcppFrame[] = [];
  for (const { direction, raw } of csms.frames) {
    if (direction !== "in") continue;
    try {
      out.push(JSON.parse(raw) as OcppFrame);
    } catch {
      // A raw frame that is not JSON is not part of the transcript.
    }
  }
  return out;
}

/** A recorded frame as the array it encodes. */
export function frameArray(frame: MockCsmsFrame): OcppFrame {
  return JSON.parse(frame.raw) as OcppFrame;
}

/** Wait until the mock has answered the station CALL `messageId`. */
export function answered(csms: MockCsms, messageId: string): Promise<unknown> {
  return csms.waitForFrame(
    (f) =>
      f.direction === "out" &&
      f.frame.kind !== "invalid" &&
      f.frame.kind !== "call" &&
      f.frame.kind !== "send" &&
      f.frame.messageId === messageId,
  );
}
