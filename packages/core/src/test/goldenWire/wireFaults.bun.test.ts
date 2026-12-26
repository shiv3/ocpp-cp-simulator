// Runs under `bun test`: a real station with a fake CSMS on a real socket.
import { afterEach, describe, expect, it } from "bun:test";

import type { WireFault } from "../../cp/domain/charge-point/wireFaults";
import { LogType } from "../../cp/shared/Logger";
import { Rig } from "./rig";

/**
 * `chargerCapabilities.faults`: the station breaks its own frames and its
 * connection as the list says, and only then.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

const faulty = (
  faults: WireFault[],
  version: "1.6" | "2.0.1" = "1.6",
): Promise<Rig> =>
  Rig.create({
    version,
    transportOptions: { chargerCapabilities: { connectors: [], faults } },
  }).then((rig) => {
    rigs.push(rig);
    return rig;
  });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isJson = (text: string): boolean => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
const rawFrames = (rig: Rig) => rig.frames.filter((f) => f.kind === "raw");

describe("frame faults", () => {
  it("malformedJson: the answer goes out as text that is not JSON, once", async () => {
    const rig = await faulty([
      { when: { on: "reply:GetConfiguration" }, do: "malformedJson" },
    ]);
    rig.csms.callNoWait("GetConfiguration", {});
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    const [bad] = rawFrames(rig);
    expect(isJson(bad.payload as string)).toBe(false);
    expect(bad.payload as string).toContain("[3,");
    // The fault fired once: the next answer is a real one.
    const second = await rig.csms.call("GetConfiguration", {});
    expect(second.kind).toBe("result");
    expect(rawFrames(rig)).toHaveLength(1);
  });

  it("truncateFrame: the answer is cut in half", async () => {
    const rig = await faulty([
      { when: { on: "reply:GetConfiguration" }, do: "truncateFrame" },
    ]);
    rig.csms.callNoWait("GetConfiguration", {});
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    const text = rawFrames(rig)[0].payload as string;
    expect(isJson(text)).toBe(false);
    expect(text.startsWith("[3,")).toBe(true);
    expect(text.endsWith("]")).toBe(false);
  });

  it("nth and every pick the matches; match looks at the payload", async () => {
    const rig = await faulty([
      {
        when: {
          on: "reply:ChangeConfiguration",
          nth: 2,
          match: { status: "Accepted" },
        },
        do: "malformedJson",
        every: true,
      },
    ]);
    const change = (key: string, value: string) =>
      rig.csms.callNoWait("ChangeConfiguration", { key, value });
    change("NoSuchKey", "1"); // NotSupported: no match
    await rig.csms.waitForFrame((f) => f.kind === "result" && f.id !== "");
    const ok = await rig.csms.call("ChangeConfiguration", {
      key: "ConnectionTimeOut",
      value: "30",
    });
    expect(ok.kind).toBe("result"); // first Accepted: nth is 2
    change("ConnectionTimeOut", "31");
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    change("ConnectionTimeOut", "32");
    await rig.csms.waitForFrame(
      (f) => f.kind === "raw" && f !== rawFrames(rig)[0],
    );
    expect(rawFrames(rig)).toHaveLength(2); // every: the second and the third
  });

  it("silence: the answer goes out, then no frame leaves for forMs", async () => {
    const rig = await faulty([
      { when: { on: "reply:GetConfiguration" }, do: "silence", forMs: 700 },
    ]);
    const first = await rig.csms.call("GetConfiguration", {});
    expect(first.kind).toBe("result");
    await expect(rig.csms.call("GetConfiguration", {}, 300)).rejects.toThrow(
      /no answer/,
    );
    await sleep(600);
    const later = await rig.csms.call("GetConfiguration", {});
    expect(later.kind).toBe("result");
  });

  it("works the same on OCPP 2.0.1", async () => {
    const rig = await faulty(
      [{ when: { on: "reply:GetVariables" }, do: "malformedJson" }],
      "2.0.1",
    );
    rig.csms.callNoWait("GetVariables", {
      getVariableData: [
        {
          component: { name: "OCPPCommCtrlr" },
          variable: { name: "HeartbeatInterval" },
        },
      ],
    });
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    expect(isJson(rawFrames(rig)[0].payload as string)).toBe(false);
  });

  it("a station without faults sends no raw frame", async () => {
    const rig = await faulty([]);
    await rig.csms.call("GetConfiguration", {});
    expect(rawFrames(rig)).toHaveLength(0);
  });
});

describe("connection faults", () => {
  it("reboot: the station boots again after the answer", async () => {
    const rig = await faulty([
      { when: { on: "reply:GetConfiguration" }, do: "reboot", afterMs: 500 },
    ]);
    const answered = await rig.csms.call("GetConfiguration", {});
    const answeredAt = Date.now();
    expect(answered.kind).toBe("result");
    await rig.csms.waitForCall("BootNotification", { nth: 2 });
    expect(Date.now() - answeredAt).toBeGreaterThanOrEqual(450);
  });

  it("dropConnection: the connection closes and the station reconnects after forMs", async () => {
    const rig = await faulty([
      {
        when: { on: "reply:GetConfiguration" },
        do: "dropConnection",
        forMs: 900,
      },
    ]);
    await rig.csms.call("GetConfiguration", {});
    const droppedAt = Date.now();
    await rig.reconnected(2);
    expect(Date.now() - droppedAt).toBeGreaterThanOrEqual(800);
  });

  it("noReconnect after a reply: the station stays down until a connect", async () => {
    const rig = await faulty([
      { when: { on: "reply:GetConfiguration" }, do: "noReconnect" },
    ]);
    await rig.csms.call("GetConfiguration", {});
    await sleep(2_500);
    expect(rig.csms.openCount).toBe(1);
    expect(rig.csms.connected).toBe(false);
    rig.cp.connect();
    await rig.reconnected(2);
    expect(rig.csms.openCount).toBe(2);
  });

  it("dropped + noReconnect: a connection the CSMS closes is not reopened", async () => {
    const rig = await faulty([{ when: { on: "dropped" }, do: "noReconnect" }]);
    rig.csms.dropConnection();
    await sleep(2_500);
    expect(rig.csms.openCount).toBe(1);
    expect(rig.csms.connected).toBe(false);
  });

  it("sent + dropConnection with every: a boot loop", async () => {
    const rig = await faulty([
      {
        when: { on: "sent:BootNotification" },
        do: "dropConnection",
        every: true,
      },
    ]);
    await rig.csms.waitForCall("BootNotification", {
      nth: 3,
      timeoutMs: 40_000,
    });
  }, 45_000);
});

describe("matchers in a trigger", () => {
  it("a $match value picks the frame", async () => {
    const rig = await faulty([
      {
        when: {
          on: "reply:ChangeConfiguration",
          match: { status: { $match: { in: ["Rejected", "NotSupported"] } } },
        },
        do: "malformedJson",
      },
    ]);
    // Accepted: not picked.
    const ok = await rig.csms.call("ChangeConfiguration", {
      key: "HeartbeatInterval",
      value: "30",
    });
    expect(ok.kind).toBe("result");
    rig.csms.callNoWait("ChangeConfiguration", {
      key: "NoSuchKey",
      value: "1",
    });
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    expect(rawFrames(rig)).toHaveLength(1);
  });
});

describe("what the station records about a changed frame", () => {
  const sentLines = (rig: Rig): string[] =>
    rig.cp.logger.getLogs().filter((l) => l.includes("Sent: "));
  const watchSent = (rig: Rig): string[] => {
    const seen: string[] = [];
    rig.cp.logger.enableTypes(LogType.WEBSOCKET);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- private transport state, observers only
    (rig.cp as any)._webSocket.observers.on(
      "frameSent",
      ({ raw }: { raw: string }) => seen.push(raw),
    );
    return seen;
  };

  it("a malformed frame is logged and observed as the bytes that went out, with a fault line", async () => {
    const rig = await faulty([
      { when: { on: "reply:ClearCache" }, do: "malformedJson" },
    ]);
    const seen = watchSent(rig);
    rig.csms.callNoWait("ClearCache", {});
    await rig.csms.waitForFrame((f) => f.kind === "raw");
    await sleep(50);
    const wire = rawFrames(rig)[0].payload as string;
    expect(seen).toEqual([wire]);
    expect(sentLines(rig).some((l) => l.includes(`Sent: ${wire}`))).toBe(true);
    const logs = rig.cp.logger.getLogs();
    expect(
      logs.some((l) => l.includes("reply:ClearCache went out altered")),
    ).toBe(true);
  });

  it("a swallowed frame is never logged or observed as sent, and says it was swallowed", async () => {
    const rig = await faulty([
      { when: { on: "reply:ClearCache" }, do: "silence", forMs: 400 },
    ]);
    const seen = watchSent(rig);
    rig.csms.callNoWait("ClearCache", {});
    await sleep(100);
    rig.csms.callNoWait("ClearCache", {});
    await sleep(100);
    // The first answer left (the fault starts after it); the second is lost.
    expect(seen).toHaveLength(1);
    expect(sentLines(rig).filter((l) => l.includes("Sent: [3,"))).toHaveLength(
      1,
    );
    expect(
      rig.cp.logger.getLogs().filter((l) => l.includes("silence swallowed")),
    ).toHaveLength(1);
  });
});
