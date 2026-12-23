import { describe, expect, it } from "vitest";

import {
  OCPP16_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  RpcCallError,
  RpcClosedError,
  RpcEndpoint,
  RpcHandlerError,
  RpcTimeoutError,
  type RpcClock,
  type RpcEndpointOptions,
  type RpcProtocolProblem,
} from "@ocpp-cp-simulator/ocpp-rpc/index";

function endpoint(options: Partial<RpcEndpointOptions> = {}) {
  const sent: string[] = [];
  const problems: RpcProtocolProblem[] = [];
  let n = 0;
  const ep = new RpcEndpoint({
    dialect: OCPP16_RPC_DIALECT,
    nextMessageId: () => `id-${++n}`,
    send: (frame) => void sent.push(frame),
    onProtocolError: (p) => void problems.push(p),
    ...options,
  });
  return { ep, sent, problems };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("RpcEndpoint call correlation", () => {
  it("settles concurrent calls by message id, whatever order the answers arrive in", async () => {
    const { ep, sent } = endpoint();
    const a = ep.call("A", {});
    const b = ep.call("B", {});
    const c = ep.call("C", {});
    expect(sent.map((s) => JSON.parse(s)[1])).toEqual(["id-1", "id-2", "id-3"]);
    ep.receive('[3,"id-3",{"n":"c"}]');
    ep.receive('[4,"id-1","GenericError","no a",{}]');
    ep.receive('[3,"id-2",{"n":"b"}]');
    await expect(c).resolves.toEqual({ n: "c" });
    await expect(b).resolves.toEqual({ n: "b" });
    await expect(a).rejects.toBeInstanceOf(RpcCallError);
  });

  it("a second answer to the same call is unmatched and does not change the result", async () => {
    const { ep, problems } = endpoint();
    const first = ep.call("A", {});
    ep.receive('[3,"id-1",{"v":1}]');
    ep.receive('[3,"id-1",{"v":2}]');
    await expect(first).resolves.toEqual({ v: 1 });
    expect(problems.map((p) => [p.reason, p.messageId])).toEqual([
      ["unmatched-response", "id-1"],
    ]);
  });

  it("an answer for an id that was never used is unmatched, not an error for another call", async () => {
    const { ep, problems } = endpoint();
    const pending = ep.call("A", {});
    ep.receive('[3,"other",{}]');
    ep.receive('[4,"other","GenericError","x",{}]');
    expect(problems.map((p) => p.reason)).toEqual([
      "unmatched-response",
      "unmatched-response",
    ]);
    ep.receive('[3,"id-1",{}]');
    await expect(pending).resolves.toEqual({});
  });

  it("the CALLERROR carries code, description and details to the caller", async () => {
    const { ep } = endpoint();
    const call = ep.call("A", {});
    ep.receive('[4,"id-1","SecurityError","denied",{"why":"x"}]');
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcCallError);
    expect(error).toMatchObject({
      errorCode: "SecurityError",
      errorDescription: "denied",
      errorDetails: { why: "x" },
    });
  });

  it("encodes the CALL exactly as [2, id, action, payload]", () => {
    const { ep, sent } = endpoint();
    void ep.call("Heartbeat", {}).catch(() => undefined);
    expect(sent).toEqual(['[2,"id-1","Heartbeat",{}]']);
    ep.close();
  });

  it("message ids are not reused after a timeout", async () => {
    let pending: (() => void) | undefined;
    const clock: RpcClock = {
      setTimeout: (fn) => {
        pending = fn;
        return 1;
      },
      clearTimeout: () => undefined,
    };
    const { ep, sent } = endpoint({ clock });
    const first = ep.call("A", {});
    pending?.();
    await expect(first).rejects.toBeInstanceOf(RpcTimeoutError);
    void ep.call("A", {}).catch(() => undefined);
    expect(sent.map((s) => JSON.parse(s)[1])).toEqual(["id-1", "id-2"]);
    ep.close();
  });

  it("the timeout error names the action, the id and the limit", async () => {
    let fire: (() => void) | undefined;
    const clock: RpcClock = {
      setTimeout: (fn) => {
        fire = fn;
        return 1;
      },
      clearTimeout: () => undefined,
    };
    const { ep } = endpoint({ clock, callTimeoutMs: 1234 });
    const call = ep.call("BootNotification", {});
    fire?.();
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcTimeoutError);
    expect((error as Error).message).toContain("BootNotification");
    expect((error as Error).message).toContain("1234");
  });

  it("uses a 30 s call timeout when none is given", () => {
    const armed: number[] = [];
    const clock: RpcClock = {
      setTimeout: (_fn, ms) => {
        armed.push(ms);
        return 1;
      },
      clearTimeout: () => undefined,
    };
    const { ep } = endpoint({ clock });
    void ep.call("A", {}).catch(() => undefined);
    expect(armed).toEqual([30_000]);
    ep.close();
  });

  it("close() is idempotent and the first reason wins", async () => {
    const { ep } = endpoint();
    const call = ep.call("A", {});
    ep.close("first");
    ep.close("second");
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RpcClosedError);
    expect((error as Error).message).toContain("first");
    await expect(ep.call("B", {})).rejects.toThrow("first");
  });
});

describe("RpcEndpoint inbound CALLs", () => {
  it("answers under the CALL's message id with [3, id, result]", async () => {
    const { ep, sent } = endpoint();
    ep.handle("Reset", () => ({ status: "Accepted" }));
    ep.receive('[2,"in-1","Reset",{"type":"Hard"}]');
    await flush();
    expect(sent).toEqual(['[3,"in-1",{"status":"Accepted"}]']);
  });

  it("passes the payload and the context to the handler", async () => {
    const { ep } = endpoint();
    const seen: unknown[] = [];
    ep.handle("Reset", (payload, context) => {
      seen.push(payload, context);
      return {};
    });
    ep.receive('[2,"in-1","Reset",{"type":"Soft"}]');
    await flush();
    expect(seen).toEqual([
      { type: "Soft" },
      { messageId: "in-1", action: "Reset" },
    ]);
  });

  it("a later handler replaces an earlier one for the same action", async () => {
    const { ep, sent } = endpoint();
    ep.handle("A", () => ({ v: 1 }));
    ep.handle("A", () => ({ v: 2 }));
    ep.receive('[2,"in-1","A",{}]');
    await flush();
    expect(sent).toEqual(['[3,"in-1",{"v":2}]']);
  });

  it("answers two overlapping CALLs each under its own id, the slower one later", async () => {
    const { ep, sent } = endpoint();
    let release: (() => void) | undefined;
    ep.handle("Slow", () => new Promise((r) => (release = () => r({ s: 1 }))));
    ep.handle("Fast", () => ({ f: 1 }));
    ep.receive('[2,"s1","Slow",{}]');
    ep.receive('[2,"f1","Fast",{}]');
    await flush();
    expect(sent).toEqual(['[3,"f1",{"f":1}]']);
    release?.();
    await flush();
    expect(sent).toEqual(['[3,"f1",{"f":1}]', '[3,"s1",{"s":1}]']);
  });

  it("uses the 2.x InternalError for a handler failure on 2.x, with a fixed description", async () => {
    const { ep, sent } = endpoint({ dialect: OCPP2X_RPC_DIALECT });
    ep.handle("A", () => {
      throw new Error("secret detail");
    });
    ep.receive('[2,"in-1","A",{}]');
    await flush();
    expect(JSON.parse(sent[0])).toEqual([
      4,
      "in-1",
      "InternalError",
      "Handler for A failed",
      {},
    ]);
    expect(sent[0]).not.toContain("secret");
  });

  it("an RpcHandlerError without details answers with {}", async () => {
    const { ep, sent } = endpoint();
    ep.handle("A", () => {
      throw new RpcHandlerError("NotSupported", "nope");
    });
    ep.receive('[2,"in-1","A",{}]');
    await flush();
    expect(JSON.parse(sent[0])).toEqual([
      4,
      "in-1",
      "NotSupported",
      "nope",
      {},
    ]);
  });
});
