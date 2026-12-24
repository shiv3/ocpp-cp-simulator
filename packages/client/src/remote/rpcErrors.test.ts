import { describe, expect, it } from "vitest";
import {
  RPC_ERROR_CODES,
  RpcFailure,
} from "@ocpp-cp-simulator/contracts/index";
import { VehicleCatalogError } from "@ocpp-cp-simulator/core/cp/domain/vehicle/VehicleCatalog";
import { publicFailure, toVehicleCatalogError } from "./rpcErrors";

describe("publicFailure", () => {
  it("timeout and disconnected have fixed texts", () => {
    expect(publicFailure("timeout")).toMatchObject({
      code: "timeout",
      message: "rpc timed out",
    });
    expect(publicFailure("disconnected")).toMatchObject({
      code: "disconnected",
      message: "disconnected",
    });
  });
  it("any other code reads as its name with spaces", () => {
    expect(publicFailure("invalid_params").message).toBe("invalid params");
    expect(publicFailure("connect_failed").message).toBe("connect failed");
    expect(publicFailure("not_found").message).toBe("not found");
  });
  it("is an RpcFailure carrying the code for every code of the contract", () => {
    for (const code of RPC_ERROR_CODES) {
      const failure = publicFailure(code);
      expect(failure).toBeInstanceOf(RpcFailure);
      expect(failure.code).toBe(code);
    }
  });
  it("never carries a retry-after", () => {
    expect(publicFailure("rate_limited").retryAfterSeconds).toBeUndefined();
  });
});

describe("toVehicleCatalogError (#458)", () => {
  it.each([
    ["unauthorized", "unauthorized"],
    ["not_found", "not_found"],
    ["rate_limited", "rate_limited"],
    ["timeout", "timeout"],
    ["unavailable", "unavailable"],
    ["invalid_params", "invalid_request"],
    ["disconnected", "network"],
    ["internal", "unavailable"],
    ["connect_failed", "unavailable"],
  ] as const)("an RPC %s failure becomes catalog kind %s", (code, kind) => {
    const error = toVehicleCatalogError(new RpcFailure(code, "daemon text"));
    expect(error).toBeInstanceOf(VehicleCatalogError);
    expect(error.kind).toBe(kind);
    expect(error.message).toBe("daemon text");
  });
  it("keeps the retry-after of a rate limit", () => {
    const error = toVehicleCatalogError(
      new RpcFailure("rate_limited", "slow down", { retryAfterSeconds: 30 }),
    );
    expect(error.retryAfterSeconds).toBe(30);
  });
  it("any other error is a network error with its message, a non-error is stringified", () => {
    expect(toVehicleCatalogError(new Error("socket closed"))).toMatchObject({
      kind: "network",
      message: "socket closed",
    });
    expect(toVehicleCatalogError("plain")).toMatchObject({
      kind: "network",
      message: "plain",
    });
    expect(toVehicleCatalogError(undefined).message).toBe("undefined");
  });
});
