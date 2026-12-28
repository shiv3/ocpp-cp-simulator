import { describe, expect, it, vi } from "vitest";
import { realClock } from "../../../../shared/clock";
import type { OcppSocket } from "../../wsUrlWithBasic";
import { openStationSession } from "../stationSession";

/** An open socket that records the closes asked of it. */
function openSocket() {
  const close = vi.fn();
  const ws = { readyState: 1, close } as unknown as OcppSocket;
  return { ws, close };
}

function session(ws: OcppSocket) {
  const texts: string[] = [];
  const opened = openStationSession({
    ws,
    protocol: "ocpp1.6",
    version: "1.6",
    url: "ws://csms.test/ocpp",
    identity: "CP-1",
    clock: realClock,
    hooks: {
      onText: (raw) => texts.push(raw),
      onReply: () => false,
      write: (_raw, onSettled) => {
        onSettled({ outcome: "written" });
        return true;
      },
    },
    onRefused: () => {},
  });
  return { opened, texts };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

describe("openStationSession", () => {
  it("hands the station a text over the SDK's default frame bound, and the next one", async () => {
    const { ws, close } = openSocket();
    const { opened, texts } = session(ws);
    expect(await opened.ready).toBe(true);
    const big = `[2,"big","DataTransfer",{"vendorId":"v","data":"${"x".repeat(1_100_000)}"}]`;
    const next = '[2,"next","Reset",{"type":"Soft"}]';
    opened.received(big);
    opened.received(next);
    await until(() => texts.length === 2);
    expect(texts).toEqual([big, next]);
    expect(close).not.toHaveBeenCalled();
    opened.dispose();
  });
});
