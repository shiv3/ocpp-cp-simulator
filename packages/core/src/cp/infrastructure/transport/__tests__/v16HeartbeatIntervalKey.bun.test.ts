import { afterEach, describe, expect, it } from "bun:test";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { answerTo, startMockCsms, type MockCsms } from "./mockCsms";
import { callOf, stationFor } from "./stationHarness";

// OCPP 1.6 §4.2: on an Accepted BootNotification.conf "the Charge Point will
// adjust the heartbeat interval in accordance with the interval from the
// response PDU". The heartbeat interval is the HeartbeatInterval key
// (§9.1.10), so GetConfiguration must report the interval in use.
describe("OCPP 1.6 BootNotification interval and the HeartbeatInterval key", () => {
  let csms: MockCsms | null = null;
  let cp: ChargePoint | null = null;

  afterEach(async () => {
    cp?.disconnect();
    cp = null;
    await csms?.stop();
    csms = null;
  });

  async function bootWith(
    interval: number,
    status: "Accepted" | "Pending" = "Accepted",
  ): Promise<{ csms: MockCsms; cp: ChargePoint }> {
    csms = startMockCsms();
    cp = stationFor(csms, "CP-HB", "OCPP-1.6J");
    cp.connect();
    const boot = await csms.waitForCall("BootNotification");
    csms.replyCallResult(boot.messageId, {
      status,
      currentTime: "2026-09-17T00:00:00.000Z",
      interval,
    });
    if (status === "Accepted") {
      await csms.waitForFrame(callOf("StatusNotification"));
    } else {
      await new Promise((r) => setTimeout(r, 20));
    }
    return { csms, cp };
  }

  async function getHeartbeatInterval(m: MockCsms): Promise<string> {
    m.send([2, "gc-1", "GetConfiguration", { key: ["HeartbeatInterval"] }]);
    const answer = await m.waitForFrame(answerTo("gc-1"));
    const payload = answer[2] as {
      configurationKey: Array<{ key: string; value?: string }>;
    };
    return payload.configurationKey[0]?.value ?? "";
  }

  it("writes the Accepted interval to HeartbeatInterval", async () => {
    const { csms: m, cp: station } = await bootWith(120);
    expect(station.heartbeat.intervalSeconds).toBe(120);
    expect(station.configuration.getInteger("HeartbeatInterval")).toBe(120);
    expect(await getHeartbeatInterval(m)).toBe("120");
  });

  it("leaves the key alone when the interval is 0", async () => {
    const { cp: station } = await bootWith(0);
    expect(station.configuration.getInteger("HeartbeatInterval")).toBe(300);
  });

  it("leaves the key alone for a Pending boot (the interval is the retry wait)", async () => {
    const { cp: station } = await bootWith(45, "Pending");
    expect(station.configuration.getInteger("HeartbeatInterval")).toBe(300);
  });
});
