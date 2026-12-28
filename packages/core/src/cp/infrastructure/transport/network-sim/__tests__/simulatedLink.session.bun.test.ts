import { describe, expect, it } from "bun:test";
import { call, createStation, defineOffer } from "@open-ocpp-stack/ocpp-ts";
import { NotTransmittedError } from "@open-ocpp-stack/ocpp-ts/rpc";
import {
  close,
  connectWebSocket,
  globalClient,
} from "@open-ocpp-stack/ocpp-ts/transports/websocket";
import { schemas } from "@open-ocpp-stack/ocpp-ts/validation/v16";
import { startMockCsms } from "../../__tests__/mockCsms";
import { simulatedLink } from "../simulatedLink";

// An ocpp-ts session over the simulated link, against a real socket (#1056,
// ocpp-ts#471): the session owns the correlation, the link only holds texts.
const slowHeartbeat = (delayMs: number) => ({
  enabled: true,
  seed: 1,
  rules: {
    slow: {
      type: "latency" as const,
      direction: "upstream" as const,
      match: { actions: ["Heartbeat"] },
      delayMs,
    },
  },
});

const station = () =>
  createStation({
    offers: [
      defineOffer({ version: "1.6", binding: "json", schemas }),
    ] as const,
  });

describe("an ocpp-ts session over simulatedLink", () => {
  it("delivers a held CALL and its reply", async () => {
    const csms = startMockCsms();
    const link = simulatedLink(globalClient(), {
      chargePointId: "CP-LINK",
      log: () => {},
    });
    link.controller.applyConfig(slowHeartbeat(150));
    try {
      const connected = await connectWebSocket(station(), {
        url: csms.url,
        identity: "CP-LINK",
        client: link.adapter,
      });
      expect(connected.ok).toBe(true);
      if (!connected.ok) return;
      const sentAt = Date.now();
      const pending = call(connected.value.session, "Heartbeat", {});
      const { messageId } = await csms.waitForCall("Heartbeat", 2_000);
      expect(Date.now() - sentAt).toBeGreaterThanOrEqual(140);
      csms.replyCallResult(messageId, { currentTime: "2026-12-27T00:00:00Z" });
      const result = await pending;
      expect(result.ok).toBe(true);
      await close(connected.value);
    } finally {
      link.dispose();
      await csms.stop();
    }
  });

  it("fails a CALL held when the connection drops as not handed over", async () => {
    const csms = startMockCsms();
    const link = simulatedLink(globalClient(), {
      chargePointId: "CP-LINK",
      log: () => {},
    });
    link.controller.applyConfig(slowHeartbeat(5_000));
    try {
      const connected = await connectWebSocket(station(), {
        url: csms.url,
        identity: "CP-LINK",
        client: link.adapter,
      });
      expect(connected.ok).toBe(true);
      if (!connected.ok) return;
      const pending = call(connected.value.session, "Heartbeat", {});
      await Bun.sleep(50);
      csms.closeCurrentConnection(1001);
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.kind).toBe("transport");
      expect(csms.received.some((frame) => frame[2] === "Heartbeat")).toBe(
        false,
      );
    } finally {
      link.dispose();
      await csms.stop();
    }
  });

  it("fails a CALL held at a forced disconnect as not handed over, before the socket drops", async () => {
    const csms = startMockCsms();
    const link = simulatedLink(globalClient(), {
      chargePointId: "CP-LINK",
      log: () => {},
    });
    link.controller.applyConfig({
      ...slowHeartbeat(5_000),
      rules: {
        ...slowHeartbeat(5_000).rules,
        manual: { type: "manual-disconnect" as const, reconnectDelayMs: 1 },
      },
    });
    try {
      const connected = await connectWebSocket(station(), {
        url: csms.url,
        identity: "CP-LINK",
        client: link.adapter,
      });
      expect(connected.ok).toBe(true);
      if (!connected.ok) return;
      const pending = call(connected.value.session, "Heartbeat", {});
      await Bun.sleep(50);
      expect(link.controller.triggerManualDisconnect("manual")).toEqual({
        ok: true,
      });
      const result = await pending;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.kind).toBe("transport");
        expect((result.error as { cause?: unknown }).cause).toBeInstanceOf(
          NotTransmittedError,
        );
      }
      expect(csms.received.some((frame) => frame[2] === "Heartbeat")).toBe(
        false,
      );
    } finally {
      link.dispose();
      await csms.stop();
    }
  });
});
