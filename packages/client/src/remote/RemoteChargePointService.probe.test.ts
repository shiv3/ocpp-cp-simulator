/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it, vi } from "vitest";

import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/connectionProbe";
import { RemoteChargePointService } from "./RemoteChargePointService";
import { toWireProbeParams } from "./wireCreateParams";

const refused: ConnectionProbeResult = {
  ok: false,
  code: "credentials_refused",
  stage: "upgrade",
  url: "wss://csms.example.com/ocpp/CP001",
  message: "The CSMS answered 401",
  httpStatus: 401,
  offeredSubprotocols: ["ocpp1.6"],
  durationMs: 12,
  warnings: [],
};

describe("cp.probe wrapper (#1132)", () => {
  it("sends the connection fields and the budget as cp.probe and returns the verdict", async () => {
    // Skip the constructor (it opens a socket): only `rpc` is used.
    const service = Object.create(RemoteChargePointService.prototype) as any;
    service.rpc = vi.fn(async () => refused);

    const result = await service.probeConnection({
      cpId: "CP001",
      wsUrl: "wss://csms.example.com/ocpp",
      ocppVersion: "1.6",
      securityProfile: 1,
      authorizationKey: "k",
      timeoutMs: 3000,
    });

    expect(result).toEqual(refused);
    expect(service.rpc).toHaveBeenCalledTimes(1);
    expect(service.rpc).toHaveBeenCalledWith("cp.probe", {
      cpId: "CP001",
      wsUrl: "wss://csms.example.com/ocpp",
      ocppVersion: "1.6",
      securityProfile: 1,
      authorizationKey: "k",
      timeoutMs: 3000,
    });
  });

  it("lets a failing call reject, as the other wrappers do", async () => {
    const service = Object.create(RemoteChargePointService.prototype) as any;
    service.rpc = vi.fn(async () => {
      throw new Error("invalid_params");
    });
    await expect(
      service.probeConnection({
        cpId: "CP001",
        wsUrl: "x",
        ocppVersion: "1.6",
      }),
    ).rejects.toThrow("invalid_params");
  });

  it("folds several supervision URLs into a wsUrl list, like cp.create", () => {
    expect(
      toWireProbeParams({
        cpId: "CP001",
        wsUrl: "ws://a/ocpp",
        ocppVersion: "1.6",
        supervisionUrls: ["ws://a/ocpp", "ws://b/ocpp"],
      } as any),
    ).toMatchObject({ wsUrl: ["ws://a/ocpp", "ws://b/ocpp"] });
  });
});
