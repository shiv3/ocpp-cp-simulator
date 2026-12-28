import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ChargePointEvent } from "../interfaces/ChargePointService";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";

vi.mock("socket.io-client", async () => {
  const { socketMockState } = await import("./__tests__/socketTestKit");
  return { io: socketMockState.io };
});

import { RemoteChargePointService } from "./RemoteChargePointService";
import {
  resetSocketMock,
  flush,
  latestSocket,
  nextAck,
  socketMockState,
  subscribeResult,
} from "./__tests__/socketTestKit";

beforeEach(resetSocketMock);

describe("RemoteChargePointService socket.io rpc", () => {
  it("getServerInfo asks the daemon for server.info (#183)", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.getServerInfo();
    const ack = nextAck();

    expect(ack.event).toBe("rpc");
    expect(ack.request).toEqual({ method: "server.info", params: {} });

    const info = {
      version: "1.2.3",
      soap: {
        publicBaseUrl: "https://a1b2.ngrok-free.app",
        path: "/ocpp/soap",
        tunnel: { provider: "ngrok", mode: "spawn" },
      },
    };
    ack.resolve({ ok: true, result: info });
    await expect(promise).resolves.toEqual(info);
  });

  it("resolves rpc calls from an ok ack", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.connect("cp-1");
    const ack = nextAck();

    expect(ack.event).toBe("rpc");
    expect(ack.request).toEqual({
      cpId: "cp-1",
      method: "connect",
      params: {},
    });

    ack.resolve({ ok: true, result: undefined });
    await expect(promise).resolves.toBeUndefined();
  });

  it("uses explicit handshake auth when supplied by the CLI client", () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700", {
      basicAuth: { username: "admin", password: "secret" },
    });

    expect(socketMockState.io).toHaveBeenCalledWith(
      "http://127.0.0.1:9700",
      expect.objectContaining({
        auth: { username: "admin", password: "secret" },
      }),
    );

    service.dispose();
  });

  it("returns raw rpc acks without translating server failures", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.runRawRpc(
      "load_scenario",
      { connector: 1, file: "/tmp/scenario.json" },
      "cp-1",
    );
    const ack = nextAck();

    expect(ack.event).toBe("rpc");
    expect(ack.request).toEqual({
      cpId: "cp-1",
      method: "load_scenario",
      params: { connector: 1, file: "/tmp/scenario.json" },
    });

    ack.resolve({
      ok: false,
      error: { code: "not_found", message: "not found" },
    });

    await expect(promise).resolves.toEqual({
      ok: false,
      error: { code: "not_found", message: "not found" },
    });
  });

  it("rejects pending rpc calls on disconnect", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.connect("cp-1");

    latestSocket().trigger("disconnect", "transport close");

    await expect(promise).rejects.toMatchObject({
      name: "RpcFailure",
      code: "disconnected",
    });
  });

  it("rejects pending rpc calls on timeout", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.connect("cp-1");

    nextAck().reject(new Error("operation has timed out"));

    await expect(promise).rejects.toMatchObject({
      name: "RpcFailure",
      code: "timeout",
    });
  });

  it("applies a subscribe snapshot before queued cp events", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const events: ChargePointEvent[] = [];

    service.subscribe("cp-1", (event) => events.push(event));
    const ack = nextAck();
    expect(ack.request.method).toBe("events.subscribe");

    latestSocket().serverEvent({
      kind: "cp",
      cpId: "cp-1",
      evt: {
        event: "status_change",
        data: { status: "Charging" },
      },
    });
    expect(events).toEqual([]);

    ack.resolve({ ok: true, result: subscribeResult("cp-1") });
    await flush();

    expect(events.map((event) => event.type)).toEqual(["status", "status"]);
    expect(events[0]).toEqual({ type: "status", status: "Available" });
    expect(events[1]).toEqual({ type: "status", status: "Charging" });
  });

  it("reconnect resync re-subscribes without cp.list or status rpc calls", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");

    service.subscribe("cp-1", () => {});
    nextAck().resolve({ ok: true, result: subscribeResult("cp-1") });
    await flush();
    latestSocket().acks.splice(0);

    latestSocket().trigger("disconnect", "transport close");
    latestSocket().trigger("connect");
    await flush();

    const resubscribe = nextAck();
    expect(resubscribe.request.method).toBe("events.subscribe");
    resubscribe.resolve({ ok: true, result: subscribeResult("cp-1") });
    await flush();

    const methods = latestSocket().acks.map((ack) => ack.request.method);
    expect(["events.subscribe", ...methods]).not.toContain("cp.list");
    expect(["events.subscribe", ...methods]).not.toContain("status");
  });

  it("throws Error with server rpc failure message", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const promise = service.connect("cp-1");

    nextAck().resolve({
      ok: false,
      error: { code: "not_found", message: "missing cp" },
    });

    await expect(promise).rejects.toBeInstanceOf(RpcFailure);
    await expect(promise).rejects.toMatchObject({
      code: "not_found",
      message: "missing cp",
    });
  });

  it("a timeout fails only its own call, not the others in flight", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const first = service.connect("cp-1");
    const second = service.disconnect("cp-2");
    const firstAck = nextAck();
    const secondAck = nextAck();

    firstAck.reject(new Error("operation has timed out"));
    await expect(first).rejects.toMatchObject({
      name: "RpcFailure",
      code: "timeout",
    });

    secondAck.resolve({ ok: true, result: { ok: true } });
    await expect(second).resolves.toBeUndefined();
  });

  it("subscribeRawEvents removes its handler when the rpc fails and on unsubscribe", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const socket = latestSocket();
    const eventHandlers = () => socket.handlers.get("event")?.size ?? 0;
    const before = eventHandlers();

    const failed = service.subscribeRawEvents("cp-1", () => undefined);
    nextAck().reject(new Error("operation has timed out"));
    await expect(failed).rejects.toMatchObject({ code: "timeout" });
    expect(eventHandlers()).toBe(before);

    const seen: unknown[] = [];
    const subscribed = service.subscribeRawEvents("cp-1", (e) => seen.push(e));
    nextAck().resolve({ ok: true, result: { ok: true } });
    const unsubscribe = await subscribed;
    expect(eventHandlers()).toBe(before + 1);
    unsubscribe();
    expect(eventHandlers()).toBe(before);
  });

  it("subscribeRawEvents asks for the kinds it is given, and for none by default", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const sent = async (events?: readonly ["log"]) => {
      const subscribed = service.subscribeRawEvents("*", () => {}, events);
      const ack = nextAck();
      ack.resolve({ ok: true, result: { ok: true } });
      await subscribed;
      return (ack.request as { params: unknown }).params;
    };
    expect(await sent()).toEqual({ scope: "*" });
    expect(await sent(["log"])).toEqual({ scope: "*", events: ["log"] });
  });
});
