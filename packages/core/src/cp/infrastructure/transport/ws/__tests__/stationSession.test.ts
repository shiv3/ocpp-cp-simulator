import { describe, expect, it, vi } from "vitest";
import { realClock, type SimClock } from "../../../../shared/clock";
import type { OcppSocket } from "../../wsUrlWithBasic";
import { openStationSession } from "../stationSession";

/** An open socket that records the closes asked of it. */
function openSocket() {
  const close = vi.fn();
  const ws = { readyState: 1, close } as unknown as OcppSocket;
  return { ws, close };
}

function session(
  ws: OcppSocket,
  version: "1.6" | "2.0.1" = "1.6",
  answer: () => Promise<void> = () => Promise.resolve(),
) {
  const texts: string[] = [];
  const calls: Array<[string, string]> = [];
  const written: string[] = [];
  const opened = openStationSession({
    ws,
    protocol: version === "1.6" ? "ocpp1.6" : "ocpp2.0.1",
    version,
    url: "ws://csms.test/ocpp",
    identity: "CP-1",
    clock: realClock,
    hooks: {
      onText: (raw) => texts.push(raw),
      onCall: (raw, messageId) => {
        texts.push(raw);
        calls.push([messageId, raw]);
        return answer();
      },
      onFault: () => {},
      onReply: () => false,
      write: (raw, onSettled) => {
        written.push(raw);
        onSettled({ outcome: "written" });
        return true;
      },
    },
    onRefused: () => {},
  });
  return { opened, texts, calls, written };
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

describe("openStationSession", () => {
  it("hands the station a text over the SDK's default frame bound, and the next one", async () => {
    const { ws, close } = openSocket();
    const { opened, texts } = session(ws);
    expect(await opened.ready).toBe(true);
    const big = `[2,"big","DataTransfer",{"vendorId":"v","data":"${"x".repeat(1_100_000)}"}]`;
    const next = '[2,"next","Reset",{"type":"Soft"}]';
    opened.received(big);
    opened.received(next);
    await until(() => texts.length === 2);
    expect(texts).toEqual([big, next]);
    expect(close).not.toHaveBeenCalled();
    opened.dispose();
  });

  /** A session with one Heartbeat CALL written, and what its hooks got. */
  async function waiting(id: string, clock: SimClock = realClock) {
    const { ws } = openSocket();
    const texts: string[] = [];
    const replies: string[] = [];
    const told: string[] = [];
    const opened = openStationSession({
      ws,
      protocol: "ocpp1.6",
      version: "1.6",
      url: "ws://csms.test/ocpp",
      identity: "CP-1",
      clock,
      hooks: {
        onText: (raw) => texts.push(raw),
        // The station reads an admitted CALL as any other text.
        onCall: (raw) => {
          texts.push(raw);
          return Promise.resolve();
        },
        onFault: () => {},
        onReply: (raw) => {
          replies.push(raw);
          return false;
        },
        write: (_raw, onSettled) => {
          queueMicrotask(() => onSettled({ outcome: "written" }));
          return true;
        },
      },
      onRefused: () => {},
    });
    await opened.ready;
    const outcome = opened.call(
      id,
      "Heartbeat",
      {},
      {
        responseMs: 60_000,
        onHanded: () => told.push("handed"),
        onSettled: ({ outcome: how }) => told.push(how),
      },
    );
    await until(() => told.length === 2);
    return { opened, texts, replies, told, outcome };
  }
  const time = '{"currentTime":"2026-01-02T03:04:05Z"}';

  it.each([
    ["a plain id", "m-1", `[3,"m-1",${time}]`],
    ["spaces", "m-1", ` [ 3 , "m-1" , ${time} ] `],
    ["an id with an escape", 'a"b', `[3,"a\\"b",${time}]`],
    ["an id escaped by the CSMS only", "m-1", `[3,"m\\u002d1",${time}]`],
  ])(
    "hands a CALL over, settles it and takes its reply: %s",
    async (_, id, raw) => {
      const { opened, texts, replies, told, outcome } = await waiting(id);
      expect(told).toEqual(["handed", "written"]);
      opened.received(raw);
      expect(await outcome).toMatchObject({ ok: true });
      expect(replies).toEqual([raw]);
      // A second one answers nothing: it is the station's to judge.
      opened.received(raw);
      await until(() => texts.length === 1);
      expect(texts).toEqual([raw]);
      expect(replies).toEqual([raw]);
      opened.dispose();
    },
  );

  it("leaves to the station what only looks like the reply, and waits on", async () => {
    const { opened, texts, replies, outcome } = await waiting("m-1");
    const others = [
      '[3,"m-1",{}', // cut short
      '[3,"m-1"]',
      '[3,"m-1",{},{}]',
      '[3,"m-1",7]',
      '[4,"m-1",{}]',
      '[2,"m-1","Reset",{"type":"Soft"}]',
      '[3,"other",{}]',
    ];
    for (const raw of others) opened.received(raw);
    await until(() => texts.length === others.length);
    expect(texts).toEqual(others);
    expect(replies).toEqual([]);
    const error = '[4,"m-1","GenericError","no",{}]';
    opened.received(error);
    expect(await outcome).toMatchObject({
      ok: false,
      error: { kind: "remote", code: "GenericError" },
    });
    expect(replies).toEqual([error]);
    opened.dispose();
  });

  it("gives the payload of a reply the SDK refuses", async () => {
    const { opened, outcome } = await waiting("m-1");
    opened.received('[3,"m-1",{"currentTime":7}]');
    expect(await outcome).toMatchObject({
      ok: false,
      error: { kind: "invalid-response" },
      reply: { currentTime: 7 },
    });
    opened.dispose();
  });

  it("arms only the deadline of the reply for a CALL", async () => {
    const delays: number[] = [];
    const clock = {
      ...realClock,
      now: () => realClock.now(),
      setTimeout: (fn: () => void, ms: number) => {
        delays.push(ms);
        return realClock.setTimeout(fn, ms);
      },
      clearTimeout: (handle: Parameters<typeof realClock.clearTimeout>[0]) =>
        realClock.clearTimeout(handle),
    };
    const { opened, outcome } = await waiting("m-1", clock);
    opened.received(`[3,"m-1",${time}]`);
    expect(await outcome).toMatchObject({ ok: true });
    expect(delays.filter((ms) => ms >= 60_000)).toEqual([60_000]);
    opened.dispose();
  });

  it("hands the station the CSMS's CALLs it admits, invalid ones too, and writes nothing for them", async () => {
    const { ws } = openSocket();
    const { opened, calls, written } = session(ws);
    expect(await opened.ready).toBe(true);
    const valid = '[2,"a","Reset",{"type":"Soft"}]';
    const invalid = '[2,"b","Reset",{"type":"Immediate"}]';
    opened.received(valid);
    opened.received(invalid);
    await until(() => calls.length === 2);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([
      ["a", valid],
      ["b", invalid],
    ]);
    expect(written).toEqual([]);
    opened.dispose();
  });

  it.each([
    ["an action no CSMS sends", "1.6", '[2,"u","FooBar",{}]'],
    ["a CALL the station sends", "1.6", '[2,"u","Heartbeat",{}]'],
    ["a signed CALL", "2.0.1", '[2,"u","Reset",{"type":"Immediate"},{}]'],
    [
      "a CALL the CSMS sends a Local Controller",
      "2.0.1",
      '[2,"u","PublishFirmware",{"location":"https://f/x","checksum":"00","requestId":1}]',
    ],
  ] as const)(
    "leaves %s to the station, unanswered by the SDK",
    async (_, version, raw) => {
      const { ws } = openSocket();
      const { opened, texts, calls, written } = session(ws, version);
      expect(await opened.ready).toBe(true);
      opened.received(raw);
      await until(() => texts.length === 1);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(texts).toEqual([raw]);
      expect(calls).toEqual([]);
      expect(written).toEqual([]);
      opened.dispose();
    },
  );

  it.each([
    ["the same CALL", '[2,"same","Reset",{"type":"Soft"}]'],
    ["another CALL", '[2,"same","Reset",{"type":"Hard"}]'],
  ])(
    "leaves to the station %s under the id of one it still answers",
    async (_, again) => {
      const { ws } = openSocket();
      const pending: Array<() => void> = [];
      const { opened, texts, calls, written } = session(
        ws,
        "1.6",
        () => new Promise<void>((resolve) => pending.push(resolve)),
      );
      expect(await opened.ready).toBe(true);
      const first = '[2,"same","Reset",{"type":"Soft"}]';
      opened.received(first);
      await until(() => calls.length === 1);
      opened.received(again);
      await until(() => texts.length === 2);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(texts).toEqual([first, again]);
      expect(calls).toEqual([["same", first]]);
      expect(written).toEqual([]);
      // Once the station is done with the first, the id is the SDK's again.
      for (const resolve of pending.splice(0)) resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
      opened.received(first);
      await until(() => calls.length === 2);
      expect(calls).toHaveLength(2);
      for (const resolve of pending.splice(0)) resolve();
      opened.dispose();
    },
  );

  it("holds no bound on the CALLs the station answers at once", async () => {
    const { ws } = openSocket();
    const pending: Array<() => void> = [];
    const { opened, calls, written } = session(
      ws,
      "1.6",
      () => new Promise<void>((resolve) => pending.push(resolve)),
    );
    expect(await opened.ready).toBe(true);
    for (let i = 0; i < 40; i++) {
      opened.received(`[2,"c${i}","Reset",{"type":"Soft"}]`);
    }
    await until(() => calls.length === 40);
    expect(calls).toHaveLength(40);
    expect(written).toEqual([]);
    for (const resolve of pending) resolve();
    opened.dispose();
  });
});
