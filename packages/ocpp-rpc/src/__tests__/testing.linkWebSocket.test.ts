// The WebSocket-shaped client over a memory link (#1086), for code that opens
// its connection with the WebSocket API.
import { describe, expect, it } from "vitest";

import {
  createMemoryLink,
  createMockCsms,
  memoryWebSocketConstructor,
  type LinkWebSocketRequest,
  type MemoryLink,
} from "@ocpp-cp-simulator/ocpp-rpc/testing/index";

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe("memoryWebSocketConstructor", () => {
  it("opens, exchanges frames with a mock CSMS and closes", async () => {
    const requests: LinkWebSocketRequest[] = [];
    let link: MemoryLink | undefined;
    const Ctor = memoryWebSocketConstructor((request) => {
      requests.push(request);
      link = createMemoryLink();
      createMockCsms({
        version: "1.6",
        link: link.csms,
        answers: { Heartbeat: { currentTime: "2026-12-24T00:00:00.000Z" } },
      });
      return { link: link.station };
    });
    const ws = new Ctor("ws://csms.test/CP1", {
      protocols: ["ocpp1.6", "ocpp2.0.1"],
    });
    const log: string[] = [];
    ws.onopen = () => log.push("open");
    ws.addEventListener("message", (e) =>
      log.push(`message ${(e as MessageEvent).data}`),
    );
    ws.onclose = (e) => log.push(`close ${e.code} ${e.reason}`);
    expect(ws.readyState).toBe(0);
    expect(requests).toEqual([
      { url: "ws://csms.test/CP1", protocols: ["ocpp1.6", "ocpp2.0.1"] },
    ]);
    await settle();
    expect(ws.readyState).toBe(1);
    expect(ws.protocol).toBe("ocpp1.6");
    ws.send(JSON.stringify([2, "m1", "Heartbeat", {}]));
    await settle();
    ws.close(1000, "done");
    expect(ws.readyState).toBe(2);
    await settle();
    expect(ws.readyState).toBe(3);
    expect(log).toEqual([
      "open",
      `message ${JSON.stringify([3, "m1", { currentTime: "2026-12-24T00:00:00.000Z" }])}`,
      "close 1000 done",
    ]);
    expect(link?.csms.isOpen).toBe(false);
  });

  it("takes the DOM form of the protocols argument", async () => {
    const Ctor = memoryWebSocketConstructor(() => ({
      link: createMemoryLink().station,
      protocol: "ocpp2.1",
    }));
    const ws = new Ctor("ws://csms.test/CP1", "ocpp2.1");
    await settle();
    expect(ws.protocol).toBe("ocpp2.1");
  });

  it("refuses with error then close 1006 when accept returns null", async () => {
    const Ctor = memoryWebSocketConstructor(() => null);
    const ws = new Ctor("ws://csms.test/CP1", []);
    const log: string[] = [];
    ws.onerror = () => log.push("error");
    ws.onclose = (e) => log.push(`close ${e.code}`);
    await settle();
    expect(log).toEqual(["error", "close 1006"]);
    expect(() => ws.send("x")).toThrow();
  });

  it("closes when the CSMS end closes", async () => {
    let link: MemoryLink | undefined;
    const Ctor = memoryWebSocketConstructor(() => {
      link = createMemoryLink();
      return { link: link.station };
    });
    const ws = new Ctor("ws://csms.test/CP1", []);
    const codes: number[] = [];
    ws.onclose = (e) => codes.push(e.code);
    await settle();
    link?.csms.close(4001, "kick");
    await settle();
    expect(codes).toEqual([4001]);
  });
});
