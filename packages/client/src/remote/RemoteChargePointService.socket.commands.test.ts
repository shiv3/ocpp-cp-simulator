/* eslint-disable @typescript-eslint/no-explicit-any */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";

vi.mock("socket.io-client", async () => {
  const { socketMockState } = await import("./__tests__/socketTestKit");
  return { io: socketMockState.io };
});

import { RemoteChargePointService } from "./RemoteChargePointService";
import {
  resetSocketMock,
  autoMeterConfig,
  connectorWire,
  evSettings,
  flush,
  latestSocket,
  nextAck,
  socketMockState,
  statusWire,
  subscribeResult,
} from "./__tests__/socketTestKit";

beforeEach(resetSocketMock);

describe("RemoteChargePointService socket.io rpc", () => {
  it("forwards the authorization cache seam and unwraps its results (#452)", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const entries = [{ idToken: "T", status: "Accepted" as const }];

    const seeded = service.seedAuthorizationCache("cp-1", entries);
    const seedAck = nextAck();
    expect(seedAck.request).toEqual({
      cpId: "cp-1",
      method: "seed_auth_cache",
      params: { entries },
    });
    seedAck.resolve({ ok: true, result: { seeded: 1 } });
    await expect(seeded).resolves.toBe(1);

    const view = { enabled: false, entries: [] };
    const read = service.getAuthorizationCache("cp-1");
    const getAck = nextAck();
    expect(getAck.request).toEqual({
      cpId: "cp-1",
      method: "get_auth_cache",
      params: {},
    });
    getAck.resolve({ ok: true, result: view });
    await expect(read).resolves.toEqual(view);

    const cleared = service.clearAuthorizationCache("cp-1");
    const clearAck = nextAck();
    expect(clearAck.request).toEqual({
      cpId: "cp-1",
      method: "clear_auth_cache",
      params: {},
    });
    clearAck.resolve({ ok: true, result: { cleared: true } });
    await expect(cleared).resolves.toBe(true);
    service.dispose();
  });

  it("sends StatusNotification options on update_connector_status rpc", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const timestamp = new Date("2026-01-02T03:04:05.000Z");
    const promise = service.sendStatusNotification(
      "cp-1",
      1,
      OCPPStatus.Faulted,
      {
        errorCode: "EVCommunicationError",
        info: "pilot lost",
        vendorErrorCode: "E-42",
        vendorId: "Vendor",
        timestamp,
        suppressChargingStateTransactionEvent: true,
      },
    );
    const ack = nextAck();

    expect(ack.request).toEqual({
      cpId: "cp-1",
      method: "update_connector_status",
      params: {
        connector: 1,
        status: "Faulted",
        errorCode: "EVCommunicationError",
        info: "pilot lost",
        vendorErrorCode: "E-42",
        vendorId: "Vendor",
        timestamp: "2026-01-02T03:04:05.000Z",
        suppressChargingStateTransactionEvent: true,
      },
    });

    ack.resolve({ ok: true, result: undefined });
    await expect(promise).resolves.toBeUndefined();
  });

  it("sends CLI OCPP command RPC payloads", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");

    const diagnostics = service.sendDiagnosticsStatusNotification(
      "cp-1",
      "Uploading",
    );
    const diagnosticsAck = nextAck();
    expect(diagnosticsAck.request).toEqual({
      cpId: "cp-1",
      method: "diagnostics_status_notification",
      params: { status: "Uploading" },
    });
    diagnosticsAck.resolve({ ok: true, result: undefined });
    await expect(diagnostics).resolves.toBeUndefined();

    const firmware = service.sendFirmwareStatusNotification(
      "cp-1",
      "Downloaded",
    );
    const firmwareAck = nextAck();
    expect(firmwareAck.request).toEqual({
      cpId: "cp-1",
      method: "firmware_status_notification",
      params: { status: "Downloaded" },
    });
    firmwareAck.resolve({ ok: true, result: undefined });
    await expect(firmware).resolves.toBeUndefined();

    const security = service.sendSecurityEventNotification(
      "cp-1",
      "SettingSystemTime",
      "clock adjusted",
    );
    const securityAck = nextAck();
    expect(securityAck.request).toEqual({
      cpId: "cp-1",
      method: "security_event_notification",
      params: { type: "SettingSystemTime", techInfo: "clock adjusted" },
    });
    securityAck.resolve({ ok: true, result: undefined });
    await expect(security).resolves.toBeUndefined();

    const sign = service.sendSignCertificate("cp-1", "-----BEGIN CSR-----");
    const signAck = nextAck();
    expect(signAck.request).toEqual({
      cpId: "cp-1",
      method: "sign_certificate",
      params: { csr: "-----BEGIN CSR-----" },
    });
    signAck.resolve({ ok: true, result: undefined });
    await expect(sign).resolves.toBeUndefined();
  });

  it("reads EV and auto-meter settings from the status snapshot", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const evSettings = {
      modelName: "Test EV",
      batteryCapacityKwh: 64,
      maxChargingPowerKw: 90,
      initialSoc: 12,
      targetSoc: 88,
    };
    const autoMeter = autoMeterConfig();

    const evPromise = service.getEVSettings("cp-1", 1);
    const evAck = nextAck();
    expect(evAck.request).toEqual({
      cpId: "cp-1",
      method: "status",
      params: {},
    });
    evAck.resolve({
      ok: true,
      result: {
        ...statusWire("cp-1"),
        connectors: [connectorWire(1, { evSettings })],
      },
    });
    await expect(evPromise).resolves.toEqual(evSettings);

    const autoPromise = service.getAutoMeterValueConfig("cp-1", 1);
    const autoAck = nextAck();
    expect(autoAck.request).toEqual({
      cpId: "cp-1",
      method: "status",
      params: {},
    });
    autoAck.resolve({
      ok: true,
      result: {
        ...statusWire("cp-1"),
        connectors: [
          connectorWire(1, {
            autoMeterValueConfig: autoMeter as unknown as Record<
              string,
              unknown
            >,
          }),
        ],
      },
    });
    await expect(autoPromise).resolves.toEqual(autoMeter);
  });

  it("sends connector settings persistence rpc payloads", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");
    const config = autoMeterConfig();

    const autoGetPromise = service.getAutoMeterConfig("cp-1", 1);
    const autoGetAck = nextAck();
    expect(autoGetAck.request).toEqual({
      method: "connector_settings.auto_meter.get",
      params: { cpId: "cp-1", connectorId: 1 },
    });
    autoGetAck.resolve({ ok: true, result: config });
    await expect(autoGetPromise).resolves.toEqual(config);

    const autoSavePromise = service.saveAutoMeterConfig("cp-1", 1, config);
    const autoSaveAck = nextAck();
    expect(autoSaveAck.request).toEqual({
      method: "connector_settings.auto_meter.save",
      params: { cpId: "cp-1", connectorId: 1, config },
    });
    autoSaveAck.resolve({ ok: true, result: { ok: true } });
    await expect(autoSavePromise).resolves.toBeUndefined();

    const socGetPromise = service.getSocMeterSync("cp-1", 1);
    const socGetAck = nextAck();
    expect(socGetAck.request).toEqual({
      method: "connector_settings.soc_meter_sync.get",
      params: { cpId: "cp-1", connectorId: 1 },
    });
    socGetAck.resolve({ ok: true, result: false });
    await expect(socGetPromise).resolves.toBe(false);

    const socSavePromise = service.saveSocMeterSync("cp-1", 1, true);
    const socSaveAck = nextAck();
    expect(socSaveAck.request).toEqual({
      method: "connector_settings.soc_meter_sync.save",
      params: { cpId: "cp-1", connectorId: 1, enabled: true },
    });
    socSaveAck.resolve({ ok: true, result: { ok: true } });
    await expect(socSavePromise).resolves.toBeUndefined();
  });

  it("reset makes a single reset rpc (cause-aware, preserves reconnect reservation)", async () => {
    const service = new RemoteChargePointService("http://127.0.0.1:9700");

    service.subscribe("cp-1", () => {});
    nextAck().resolve({ ok: true, result: subscribeResult("cp-1") });
    await flush();
    latestSocket().acks.splice(0);

    // Auto-resolve every rpc ack across all sockets until reset settles
    // (order-robust against any interleaved reconnect resync).
    let settled = false;
    const promise = service.reset("cp-1").then(() => {
      settled = true;
    });
    for (let i = 0; i < 100 && !settled; i++) {
      await flush();
      for (const sock of socketMockState.sockets) {
        let ack = sock.acks.shift();
        while (ack) {
          ack.resolve({
            ok: true,
            result:
              ack.request.method === "events.subscribe"
                ? subscribeResult("cp-1")
                : undefined,
          });
          ack = sock.acks.shift();
        }
      }
    }
    await promise;
    expect(settled).toBe(true);

    // reset = single "reset" rpc (cause-aware, preserves reconnect reservation).
    const methods = socketMockState.sockets.flatMap((sock) =>
      sock.emitWithAck.mock.calls.map(
        (call) => (call[1] as { method: string }).method,
      ),
    );
    expect(methods).toContain("reset");
    expect(methods).not.toContain("disconnect");
    expect(methods).not.toContain("connect");
  });
});
