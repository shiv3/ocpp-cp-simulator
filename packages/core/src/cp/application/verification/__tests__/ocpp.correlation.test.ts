import { describe, expect, it } from "vitest";

import {
  findAllCalls,
  findCall,
  findResponseFor,
  parseFrameMessage,
  parseLog,
  parseLogLine,
  transactionIdsOf,
  type Frame,
} from "../ocpp";

const line = (dir: "Sent" | "Received", body: string, level = "INFO") =>
  `[2026-07-13T00:00:00.000Z] [${level}] [WebSocket] ${dir}: ${body}`;

// OCPP-J §4.1-4.3: CALL [2, id, action, payload], CALLRESULT [3, id, payload],
// CALLERROR [4, id, code, description, details]; a response carries the
// uniqueId of its CALL.
describe("parseFrameMessage edge cases", () => {
  it("parses a CALLERROR with its code, description and details", () => {
    const f = parseFrameMessage(
      'Received: [4,"u1","NotImplemented","no such action",{"a":1}]',
      "ts",
    );
    expect(f).toMatchObject({
      kind: "callerror",
      direction: "received",
      uniqueId: "u1",
      errorCode: "NotImplemented",
      errorDescription: "no such action",
      errorDetails: { a: 1 },
    });
  });

  it.each([
    ["an unknown message type", 'Sent: [9,"u","X",{}]'],
    ["a CALL without a payload", 'Sent: [2,"u","Heartbeat"]'],
    ["a CALL whose action is not a string", 'Sent: [2,"u",5,{}]'],
    ["a CALLRESULT without a payload", 'Received: [3,"u"]'],
    ["a CALLERROR that is too short", 'Received: [4,"u","Code","desc"]'],
    ["an empty uniqueId", 'Sent: [2,"","Heartbeat",{}]'],
    ["a message type that is not a number", 'Sent: ["2","u","Heartbeat",{}]'],
    ["JSON that is not an array", 'Sent: [{"a":1}]'],
    ["malformed JSON", 'Sent: [2,"u","Heartbeat",{]'],
    ["a line with another prefix", 'Queued: [2,"u","Heartbeat",{}]'],
  ])("returns null for %s", (_label, message) => {
    expect(parseFrameMessage(message, "ts")).toBeNull();
  });

  it("numbers are accepted as uniqueIds and become strings", () => {
    expect(parseFrameMessage('Sent: [2,7,"Heartbeat",{}]', "ts")).toMatchObject(
      { uniqueId: "7" },
    );
  });
});

describe("parseLogLine / parseLog", () => {
  it("keeps the whole line as raw and the timestamp of the prefix", () => {
    const l = line("Sent", '[2,"u","Heartbeat",{}]');
    expect(parseLogLine(l)).toMatchObject({
      timestamp: "2026-07-13T00:00:00.000Z",
      raw: l,
    });
  });

  it("ignores lines that are not frames", () => {
    expect(parseLogLine("")).toBeNull();
    expect(parseLogLine("plain text")).toBeNull();
    expect(parseLogLine('{"event":"x"}')).toBeNull();
    expect(parseLogLine("[ts] [INFO] [WebSocket] connected")).toBeNull();
  });

  it("parses a capture in order and skips the noise between frames", () => {
    const text = [
      line("Sent", '[2,"a","BootNotification",{}]'),
      "some other output",
      line("Received", '[3,"a",{"status":"Accepted"}]'),
      "",
    ].join("\n");
    expect(parseLog(text).map((f) => f.kind)).toEqual(["call", "callresult"]);
  });
});

describe("findCall / findAllCalls", () => {
  const frames = parseLog(
    [
      line("Sent", '[2,"1","StatusNotification",{"n":1}]'),
      line("Received", '[2,"2","Reset",{}]'),
      line("Sent", '[2,"3","StatusNotification",{"n":2}]'),
    ].join("\n"),
  );

  it("finds the n-th call of an action in one direction", () => {
    expect(findCall(frames, "sent", "StatusNotification")?.uniqueId).toBe("1");
    expect(findCall(frames, "sent", "StatusNotification", 1)?.uniqueId).toBe(
      "3",
    );
    expect(findCall(frames, "sent", "StatusNotification", 2)).toBeUndefined();
  });

  it("does not mix directions", () => {
    expect(findCall(frames, "sent", "Reset")).toBeUndefined();
    expect(findCall(frames, "received", "Reset")?.uniqueId).toBe("2");
  });

  it("lists every call of an action, in order", () => {
    expect(
      findAllCalls(frames, "sent", "StatusNotification").map((c) => c.uniqueId),
    ).toEqual(["1", "3"]);
    expect(findAllCalls(frames, "received", "StatusNotification")).toEqual([]);
  });
});

describe("findResponseFor", () => {
  it("pairs a response with its call by uniqueId, not by adjacency", () => {
    const frames = parseLog(
      [
        line("Sent", '[2,"A","StartTransaction",{}]'),
        line("Sent", '[2,"B","StatusNotification",{}]'),
        line("Received", '[3,"B",{}]'),
        line("Received", '[3,"A",{"transactionId":5}]'),
      ].join("\n"),
    );
    const start = findCall(frames, "sent", "StartTransaction")!;
    expect(findResponseFor(frames, start)).toMatchObject({
      uniqueId: "A",
      payload: { transactionId: 5 },
    });
  });

  it("looks for the answer on the other side of the wire", () => {
    const frames = parseLog(
      [
        line("Received", '[2,"X","Reset",{}]'),
        line("Received", '[3,"X",{}]'),
        line("Sent", '[3,"X",{"status":"Accepted"}]'),
      ].join("\n"),
    );
    const reset = findCall(frames, "received", "Reset")!;
    expect(findResponseFor(frames, reset)).toMatchObject({ direction: "sent" });
  });

  it("never matches a response that precedes its call, even with the same uniqueId", () => {
    const frames = parseLog(
      [
        line("Received", '[3,"dup",{"old":true}]'),
        line("Sent", '[2,"dup","Heartbeat",{}]'),
      ].join("\n"),
    );
    expect(
      findResponseFor(frames, findCall(frames, "sent", "Heartbeat")!),
    ).toBeUndefined();
  });

  it("returns a CALLERROR as the answer when that is what came", () => {
    const frames = parseLog(
      [
        line("Sent", '[2,"E","Heartbeat",{}]'),
        line("Received", '[4,"E","InternalError","x",{}]'),
      ].join("\n"),
    );
    expect(
      findResponseFor(frames, findCall(frames, "sent", "Heartbeat")!)?.kind,
    ).toBe("callerror");
  });

  it("searches from the start for a call that is not in the list", () => {
    const frames: Frame[] = parseLog(line("Received", '[3,"Z",{}]'));
    const stray = parseFrameMessage('Sent: [2,"Z","Heartbeat",{}]', "ts");
    expect(findResponseFor(frames, stray as never)).toMatchObject({
      uniqueId: "Z",
    });
  });
});

describe("transactionIdsOf", () => {
  it("takes the 1.6 transactionId from the answer to a StartTransaction, once each", () => {
    const frames = parseLog(
      [
        line("Sent", '[2,"1","StartTransaction",{}]'),
        line("Received", '[3,"1",{"transactionId":11}]'),
        line("Sent", '[2,"2","StartTransaction",{}]'),
        line("Received", '[3,"2",{"transactionId":11}]'),
        line("Sent", '[2,"3","StartTransaction",{}]'),
      ].join("\n"),
    );
    expect(transactionIdsOf(frames)).toEqual([11]);
  });

  it("takes the 2.x id from a TransactionEvent of type Started, not from Updated or Ended", () => {
    const event = (id: string, eventType: string, txId: string) =>
      line(
        "Sent",
        `[2,"${id}","TransactionEvent",{"eventType":"${eventType}","transactionInfo":{"transactionId":"${txId}"}}]`,
      );
    const frames = parseLog(
      [
        event("1", "Started", "tx-a"),
        event("2", "Updated", "tx-a"),
        event("3", "Started", "tx-b"),
        event("4", "Ended", "tx-c"),
      ].join("\n"),
    );
    expect(transactionIdsOf(frames)).toEqual(["tx-a", "tx-b"]);
  });

  it("ignores a start the CSMS answered with an error or with no id", () => {
    const frames = parseLog(
      [
        line("Sent", '[2,"1","StartTransaction",{}]'),
        line("Received", '[4,"1","InternalError","x",{}]'),
        line("Sent", '[2,"2","StartTransaction",{}]'),
        line("Received", '[3,"2",{"transactionId":""}]'),
      ].join("\n"),
    );
    expect(transactionIdsOf(frames)).toEqual([]);
  });
});
