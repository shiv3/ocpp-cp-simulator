import { describe, expect, it } from "vitest";
import { RPC_TIMEOUT_MS, RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import type { Socket } from "socket.io-client";
import { RemoteRpcTransport } from "./RemoteRpcTransport";

/** A socket whose acks the test settles by hand. */
class FakeSocket {
  connected = true;
  /** As socket.io's: true while it is connected or will (re)connect. */
  active = true;
  connectCalls = 0;
  timeoutMs: number[] = [];
  emitted: Array<{ event: string; payload: unknown }> = [];
  private waiting: Array<{
    resolve: (ack: unknown) => void;
    reject: (error: Error) => void;
  }> = [];
  connect() {
    this.connectCalls++;
    this.connected = this.active = true;
  }
  timeout(ms: number) {
    this.timeoutMs.push(ms);
    return {
      emitWithAck: (event: string, payload: unknown) => {
        this.emitted.push({ event, payload });
        return new Promise((resolve, reject) =>
          this.waiting.push({ resolve, reject }),
        );
      },
    };
  }
  ack(index: number, value: unknown) {
    this.waiting[index].resolve(value);
  }
  fail(index: number) {
    this.waiting[index].reject(new Error("operation has timed out"));
  }
}

const make = () => {
  const socket = new FakeSocket();
  return {
    socket,
    transport: new RemoteRpcTransport(socket as unknown as Socket),
  };
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("RemoteRpcTransport", () => {
  it("emits an rpc request with the method, params and cpId under the RPC deadline", async () => {
    const { socket, transport } = make();
    const call = transport.rpc("cp.list" as never, {} as never, "CP1");
    expect(socket.emitted).toEqual([
      {
        event: "rpc",
        payload: { cpId: "CP1", method: "cp.list", params: {} },
      },
    ]);
    expect(socket.timeoutMs).toEqual([RPC_TIMEOUT_MS]);
    socket.ack(0, { ok: true, result: [] });
    await expect(call).resolves.toEqual([]);
  });

  it("leaves cpId out of a daemon-level request", async () => {
    const { socket, transport } = make();
    const call = transport.rpc("daemon.ping" as never, {} as never);
    expect(socket.emitted[0]?.payload).not.toHaveProperty("cpId");
    socket.ack(0, { ok: true, result: null });
    await call;
  });

  it("maps a failed ack to an RpcFailure with code, message and retry-after", async () => {
    const { socket, transport } = make();
    const call = transport.rpc("cp.list" as never, {} as never);
    socket.ack(0, {
      ok: false,
      error: { code: "rate_limited", message: "slow", retryAfterSeconds: 7 },
    });
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcFailure);
    expect(error).toMatchObject({
      code: "rate_limited",
      message: "slow",
      retryAfterSeconds: 7,
    });
  });

  it.each([
    [undefined],
    [null],
    ["ok"],
    [{}],
    [{ ok: "yes" }],
    [{ ok: false }],
    [{ ok: false, error: { code: 5, message: "m" } }],
    [{ ok: false, error: { code: "internal" } }],
  ])(
    "an ack that is not an rpc ack (%j) is an internal failure",
    async (ack) => {
      const { socket, transport } = make();
      const call = transport.rpc("cp.list" as never, {} as never);
      socket.ack(0, ack);
      await expect(call).rejects.toMatchObject({
        code: "internal",
        message: "invalid rpc ack",
      });
    },
  );

  it("reconnects a socket that gave up before emitting", async () => {
    const { socket, transport } = make();
    socket.connected = socket.active = false;
    const call = transport.rpc("cp.list" as never, {} as never);
    expect(socket.connectCalls).toBe(1);
    socket.ack(0, { ok: true, result: 1 });
    await call;
  });

  it("leaves a socket alone that is connecting", async () => {
    const { socket, transport } = make();
    socket.connected = false;
    const call = transport.rpc("cp.list" as never, {} as never);
    expect(socket.connectCalls).toBe(0);
    socket.ack(0, { ok: true, result: 1 });
    await call;
  });

  it("does not touch a connected socket", async () => {
    const { socket, transport } = make();
    const call = transport.rpc("cp.list" as never, {} as never);
    expect(socket.connectCalls).toBe(0);
    socket.ack(0, { ok: true, result: 1 });
    await call;
  });

  it("emitRpcAck hands back the ack as it is, failures included", async () => {
    const { socket, transport } = make();
    const failed = { ok: false, error: { code: "not_found", message: "x" } };
    const call = transport.emitRpcAck({ method: "m", params: {} });
    socket.ack(0, failed);
    await expect(call).resolves.toEqual(failed);
  });

  it("a lone call that times out rejects with the public timeout failure", async () => {
    const { socket, transport } = make();
    const call = transport.rpc("cp.list" as never, {} as never);
    socket.fail(0);
    await expect(call).rejects.toMatchObject({
      code: "timeout",
      message: "rpc timed out",
    });
  });

  it("rejectPending(disconnected) rejects every call in flight and later answers are ignored", async () => {
    const { socket, transport } = make();
    const a = transport.rpc("cp.list" as never, {} as never);
    const b = transport.rpc("cp.list" as never, {} as never);
    transport.rejectPending("disconnected");
    await expect(a).rejects.toMatchObject({ code: "disconnected" });
    await expect(b).rejects.toMatchObject({ code: "disconnected" });
    socket.ack(0, { ok: true, result: 1 });
    await tick();
    // still rejected: the first settlement wins
    await expect(a).rejects.toMatchObject({ code: "disconnected" });
  });

  it("rejectPending with nothing in flight does nothing, and settled calls are not rejected again", async () => {
    const { socket, transport } = make();
    transport.rejectPending("disconnected");
    const call = transport.rpc("cp.list" as never, {} as never);
    socket.ack(0, { ok: true, result: "done" });
    await expect(call).resolves.toBe("done");
    transport.rejectPending("disconnected");
    await expect(call).resolves.toBe("done");
  });

  it("answers concurrent calls to the right callers whatever order the acks come in", async () => {
    const { socket, transport } = make();
    const a = transport.rpc("cp.list" as never, {} as never);
    const b = transport.rpc("cp.list" as never, {} as never);
    socket.ack(1, { ok: true, result: "second" });
    socket.ack(0, { ok: true, result: "first" });
    await expect(a).resolves.toBe("first");
    await expect(b).resolves.toBe("second");
  });
});
