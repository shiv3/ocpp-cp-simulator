// The mock CSMS of the test-support entry (#1086), driven the way a test
// would: a station RpcEndpoint on one end of a memory link, the mock on the
// other, no socket and no platform timer.
import { describe, expect, it } from "vitest";

import {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  RpcCallError,
  RpcClosedError,
  RpcHandlerError,
  RpcTimeoutError,
  type RpcDialect,
} from "@ocpp-cp-simulator/ocpp-rpc/index";
import {
  ManualClock,
  createLinkedEndpoint,
  createMemoryLink,
  createMockCsms,
  type MockCsmsOptions,
  type MockCsmsVersion,
} from "@ocpp-cp-simulator/ocpp-rpc/testing/index";

const DIALECTS: Record<MockCsmsVersion, RpcDialect> = {
  "1.6": OCPP16_RPC_DIALECT,
  "2.0.1": OCPP2X_RPC_DIALECT,
  "2.1": OCPP21_RPC_DIALECT,
};

const BOOT: Record<MockCsmsVersion, object> = {
  "1.6": { chargePointVendor: "Vendor", chargePointModel: "Model" },
  "2.0.1": {
    chargingStation: { model: "Model", vendorName: "Vendor" },
    reason: "PowerUp",
  },
  "2.1": {
    chargingStation: { model: "Model", vendorName: "Vendor" },
    reason: "PowerUp",
  },
};
const CURRENT_TIME = "2026-12-24T00:00:00.000Z";
const ACCEPTED = {
  status: "Accepted",
  currentTime: CURRENT_TIME,
  interval: 300,
};

function rig(
  version: MockCsmsVersion,
  options: Partial<Omit<MockCsmsOptions, "version" | "link">> = {},
) {
  const clock = new ManualClock();
  const link = createMemoryLink();
  const csms = createMockCsms({ version, link: link.csms, clock, ...options });
  let n = 0;
  const station = createLinkedEndpoint(link.station, {
    dialect: DIALECTS[version],
    clock,
    callTimeoutMs: 1_000,
    nextMessageId: () => `cs-${++n}`,
  });
  return { clock, link, csms, station };
}

/** Let the memory link and async handlers run. */
const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe.each(["1.6", "2.0.1", "2.1"] as const)(
  "MockCsms on OCPP %s",
  (version) => {
    it("answers a BootNotification with a fixed payload and records both frames", async () => {
      const { csms, station } = rig(version, {
        answers: { BootNotification: ACCEPTED },
        validate: true,
      });
      await expect(
        station.call("BootNotification", BOOT[version]),
      ).resolves.toEqual(ACCEPTED);
      expect(csms.calls("BootNotification")).toEqual([
        {
          messageId: "cs-1",
          action: "BootNotification",
          payload: BOOT[version],
        },
      ]);
      expect(csms.frames.map((f) => [f.direction, f.raw])).toEqual([
        ["in", JSON.stringify([2, "cs-1", "BootNotification", BOOT[version]])],
        ["out", JSON.stringify([3, "cs-1", ACCEPTED])],
      ]);
    });

    it("answers with a function of the request", async () => {
      const { station } = rig(version, {
        answers: {
          DataTransfer: (payload) => ({
            status: "Accepted",
            data: (payload as { data: string }).data.toUpperCase(),
          }),
        },
      });
      await expect(
        station.call("DataTransfer", { vendorId: "v", data: "abc" }),
      ).resolves.toEqual({ status: "Accepted", data: "ABC" });
    });

    it("answers with a CALLERROR on request, NotImplemented without an answer", async () => {
      const { csms, station } = rig(version);
      csms.answerError("Authorize", "SecurityError", "no");
      await expect(station.call("Authorize", {})).rejects.toMatchObject({
        errorCode: "SecurityError",
        errorDescription: "no",
      });
      const missing = station.call("Heartbeat", {});
      await expect(missing).rejects.toBeInstanceOf(RpcCallError);
      await expect(missing).rejects.toMatchObject({
        errorCode: DIALECTS[version].notImplemented,
      });
    });

    it("records a CALL it never answers, and the station times out", async () => {
      const { csms, clock, station } = rig(version);
      csms.noAnswer("StatusNotification");
      const call = station.call("StatusNotification", {});
      await settle();
      expect(csms.calls("StatusNotification")).toHaveLength(1);
      expect(csms.frames.filter((f) => f.direction === "out")).toEqual([]);
      clock.advance(1_000);
      await expect(call).rejects.toBeInstanceOf(RpcTimeoutError);
    });

    it("uses the fallback for actions without an answer", async () => {
      const { station } = rig(version, {
        answers: { Heartbeat: { currentTime: CURRENT_TIME } },
        fallback: {},
      });
      await expect(station.call("StatusNotification", {})).resolves.toEqual({});
      await expect(station.call("Heartbeat", {})).resolves.toEqual({
        currentTime: CURRENT_TIME,
      });
    });

    it("sends a CSMS-initiated CALL and resolves with the station's answer", async () => {
      const { csms, station } = rig(version);
      station.handle("Reset", () => ({ status: "Accepted" }));
      await expect(csms.call("Reset", { type: "Soft" })).resolves.toEqual({
        status: "Accepted",
      });
      expect(csms.frames[0]).toMatchObject({
        direction: "out",
        frame: { kind: "call", messageId: "csms-1", action: "Reset" },
      });
    });

    it("waitForCall hands out each CALL once, received or still to come", async () => {
      const { csms, station } = rig(version, { fallback: {} });
      void station.call("Heartbeat", { n: 1 });
      await settle();
      await expect(csms.waitForCall("Heartbeat")).resolves.toMatchObject({
        payload: { n: 1 },
      });
      const later = csms.waitForCall("Heartbeat");
      void station.call("Heartbeat", { n: 2 });
      void station.call("Heartbeat", { n: 3 });
      await expect(later).resolves.toMatchObject({ payload: { n: 2 } });
      await expect(csms.waitForCall("Heartbeat")).resolves.toMatchObject({
        payload: { n: 3 },
      });
    });

    it("waitForFrame finds a recorded frame or waits for the next match", async () => {
      const { csms, station } = rig(version, { fallback: {} });
      void station.call("Heartbeat", {});
      await expect(
        csms.waitForFrame((f) => f.direction === "out"),
      ).resolves.toMatchObject({ raw: JSON.stringify([3, "cs-1", {}]) });
      await expect(
        csms.waitForFrame((f) => f.direction === "in"),
      ).resolves.toMatchObject({
        frame: { kind: "call", action: "Heartbeat" },
      });
    });

    it("times a lost answer out on the manual clock, with no real wait", async () => {
      const { csms, clock, link, station } = rig(version, {
        answers: { Heartbeat: { currentTime: CURRENT_TIME } },
      });
      link.csms.dropNext();
      const call = station.call("Heartbeat", {});
      await settle();
      expect(csms.calls("Heartbeat")).toHaveLength(1);
      clock.advance(999);
      await settle();
      clock.advance(1);
      await expect(call).rejects.toBeInstanceOf(RpcTimeoutError);
    });

    it("rejects calls on both sides when the link closes", async () => {
      const { csms, station } = rig(version);
      const fromStation = station.call("Heartbeat", {});
      const fromCsms = csms.call("Reset", { type: "Soft" });
      csms.close(1001, "going away");
      await expect(fromStation).rejects.toBeInstanceOf(RpcClosedError);
      await expect(fromCsms).rejects.toBeInstanceOf(RpcClosedError);
    });

    it("records a frame that is not OCPP-J and reports it", async () => {
      const { csms, link } = rig(version);
      link.station.send("not json");
      await settle();
      expect(csms.frames[0]).toMatchObject({
        direction: "in",
        frame: { kind: "invalid", reason: "not-json" },
      });
      expect(csms.problems.map((p) => p.reason)).toEqual(["not-json"]);
    });

    it("writes a raw frame as given", async () => {
      const { csms, link } = rig(version);
      const seen: string[] = [];
      link.station.onMessage((f) => seen.push(f));
      csms.sendRaw("[9]");
      await settle();
      expect(seen).toEqual(["[9]"]);
    });
  },
);

describe("MockCsms on OCPP 2.1: SEND and CALLRESULTERROR", () => {
  it("sends a SEND the station takes, and records a SEND from the station", async () => {
    const { csms, station } = rig("2.1");
    const atStation: unknown[] = [];
    station.handleSend("NotifyPeriodicEventStream", (p) => {
      atStation.push(p);
    });
    expect(csms.send("NotifyPeriodicEventStream", { id: 1 })).toBe("csms-1");
    const taken: unknown[] = [];
    csms.acceptSend("NotifyPeriodicEventStream", (p) => taken.push(p));
    station.send("NotifyPeriodicEventStream", { id: 2 });
    await settle();
    expect(atStation).toEqual([{ id: 1 }]);
    expect(taken).toEqual([{ id: 2 }]);
    expect(csms.sends()).toEqual([
      {
        messageId: "cs-1",
        action: "NotifyPeriodicEventStream",
        payload: { id: 2 },
      },
    ]);
    expect(csms.problems).toEqual([]);
  });

  it("lists an untaken SEND as a problem and never answers it", async () => {
    const { csms, station } = rig("2.1");
    station.send("NotifyPeriodicEventStream", { id: 2 });
    await settle();
    expect(csms.sends()).toHaveLength(1);
    expect(csms.problems.map((p) => p.reason)).toEqual(["unhandled-send"]);
    expect(csms.frames.filter((f) => f.direction === "out")).toEqual([]);
  });

  it("answers a station CALLRESULT with a CALLRESULTERROR", async () => {
    const { csms, link } = rig("2.1");
    const seen: string[] = [];
    link.station.onMessage((f) => seen.push(f));
    csms.sendCallResultError("cs-7", "FormatViolation", "bad");
    await settle();
    expect(seen).toEqual([
      JSON.stringify([5, "cs-7", "FormatViolation", "bad", {}]),
    ]);
  });

  it("collects the CALLRESULTERRORs the station sends", async () => {
    const { csms, station } = rig("2.1");
    station.sendCallResultError("csms-3", "InternalError", "could not");
    await settle();
    expect(csms.callResultErrors).toMatchObject([
      { messageId: "csms-3", errorCode: "InternalError" },
    ]);
  });

  it("refuses SEND on 1.6 and 2.0.1", () => {
    for (const version of ["1.6", "2.0.1"] as const) {
      const { csms } = rig(version);
      expect(() => csms.send("NotifyPeriodicEventStream", {})).toThrow();
    }
  });

  it("answers with the handler's CALLERROR from a function answer", async () => {
    const { station } = rig("2.1", {
      answers: {
        Authorize: () => {
          throw new RpcHandlerError("SecurityError", "blocked");
        },
      },
    });
    await expect(station.call("Authorize", {})).rejects.toMatchObject({
      errorCode: "SecurityError",
    });
  });
});
