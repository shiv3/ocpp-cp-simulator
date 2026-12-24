import { describe, expect, it } from "vitest";
import { RpcFailure } from "@ocpp-cp-simulator/contracts/index";
import { OcppCallRejectedError } from "@ocpp-cp-simulator/core/cp/domain/errors/OcppCallErrors";
import type { RegistryChargePointService } from "../../RegistryChargePointService";
import { dispatchFacadeCpCommand } from "../facadeCpCommands";

// The per-charge-point RPCs the daemon answers itself
// (rpc/facadeCpCommands.ts), on a fake service, against the method table of
// docs/concepts/control-plane.md.

function service(overrides: Record<string, (...a: never[]) => unknown> = {}) {
  const calls: Array<[string, unknown[]]> = [];
  const svc = new Proxy(
    {},
    {
      get: (_t, name: string) => {
        if (name === "then") return undefined;
        return (...args: never[]) => {
          calls.push([name, args]);
          const fn = overrides[name];
          if (fn) return fn(...args);
          if (name === "resolveIdTag")
            return (args[1] as string | undefined) ?? "POOL-TAG";
          return undefined;
        };
      },
    },
  ) as unknown as RegistryChargePointService;
  return { svc, calls };
}

const run = (
  svc: RegistryChargePointService,
  method: string,
  params: unknown = {},
) => dispatchFacadeCpCommand(svc, { method, params } as never, "CP1");

describe("dispatchFacadeCpCommand", () => {
  // control-plane.md `disconnect`: "With stopTransactions: true the running
  // transactions are stopped first ... Default: they stay open".
  it("disconnect closes at once by default, and stops transactions first with stopTransactions", async () => {
    const plain = service();
    await run(plain.svc, "disconnect");
    expect(plain.calls).toEqual([["disconnect", ["CP1"]]]);

    const stopping = service();
    await run(stopping.svc, "disconnect", {
      stopTransactions: true,
      reason: "bye",
    });
    expect(stopping.calls).toEqual([
      ["stopTransactionsThenClose", ["CP1", "disconnect", "bye"]],
    ]);
  });

  // control-plane.md `start_transaction`: "tagId is optional since #299 —
  // omitted, the charge point draws from its idTag pool".
  it("start_transaction without tagId draws from the pool for that connector; an explicit tag is kept", async () => {
    const drawn = service();
    await run(drawn.svc, "start_transaction", { connector: 2 });
    expect(drawn.calls[0]).toEqual(["resolveIdTag", ["CP1", undefined, 2]]);
    expect(drawn.calls[1][0]).toBe("startTransaction");
    expect(drawn.calls[1][1].slice(0, 3)).toEqual(["CP1", 2, "POOL-TAG"]);

    const explicit = service();
    await run(explicit.svc, "start_transaction", {
      connector: 1,
      tagId: "MINE",
      idTokenType: "Central",
    });
    expect(explicit.calls[1][1]).toEqual([
      "CP1",
      1,
      "MINE",
      {
        triggerReason: undefined,
        chargingState: undefined,
        idTokenType: "Central",
      },
    ]);
  });

  it("start_transaction answers whether the transaction started, and why not", async () => {
    const outcome = { started: false, refusal: "starting" };
    const { svc } = service({ startTransaction: () => outcome });
    expect(await run(svc, "start_transaction", { connector: 1 })).toEqual({
      handled: true,
      value: outcome,
    });
  });

  it("authorize without tagId draws from the pool too (#299)", async () => {
    const { svc, calls } = service();
    await run(svc, "authorize", {});
    expect(calls.at(-1)).toEqual(["authorize", ["CP1", "POOL-TAG", undefined]]);
  });

  it("data_transfer and send_ocpp_call return the answer as the result (#348, #389)", async () => {
    const answer = { status: "Accepted", data: "x" };
    const { svc } = service({
      sendDataTransfer: () => answer,
      sendOcppCall: () => ({ kind: "callError", errorCode: "NotSupported" }),
    });
    await expect(run(svc, "data_transfer", { vendorId: "V" })).resolves.toEqual(
      { handled: true, value: answer },
    );
    await expect(
      run(svc, "send_ocpp_call", { action: "Heartbeat" }),
    ).resolves.toEqual({
      handled: true,
      value: { kind: "callError", errorCode: "NotSupported" },
    });
  });

  it("a refused expert call is invalid_params with the reason (#389)", async () => {
    const { svc } = service({
      sendOcppCall: () => {
        throw new OcppCallRejectedError("unsupported_transport", "SOAP");
      },
    });
    const err = await run(svc, "send_ocpp_call", { action: "Heartbeat" }).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RpcFailure);
    expect((err as RpcFailure).code).toBe("invalid_params");
  });

  it("status of an unknown charge point is not_found", async () => {
    const { svc } = service({ getChargePoint: () => undefined });
    const err = await run(svc, "status").then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(RpcFailure);
    expect((err as RpcFailure).code).toBe("not_found");
  });

  it("a method it does not own is left to the caller (handled: false)", async () => {
    const { svc, calls } = service();
    await expect(run(svc, "cp.list")).resolves.toEqual({ handled: false });
    expect(calls).toEqual([]);
  });
});
