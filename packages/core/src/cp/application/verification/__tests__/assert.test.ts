import { describe, expect, it } from "vitest";

import {
  AssertRecorder,
  assertEq,
  assertIdTagInfoStatus,
  assertLineAfter,
  assertLineMatches,
  assertLineOrder,
  assertNoLineMatches,
  assertNonEmpty,
  assertNotSent,
  assertReceived,
  assertResponseStatus,
  assertSent,
  assertTrue,
} from "../assert";
import { parseLog } from "../ocpp";

const line = (dir: "Sent" | "Received", body: string) =>
  `[2026-07-13T00:00:00.000Z] [INFO] [WebSocket] ${dir}: ${body}`;
const frames = (...lines: string[]) => parseLog(lines.join("\n"));

describe("AssertRecorder", () => {
  it("counts checks and fails the verdict on any failure", () => {
    const rec = new AssertRecorder();
    expect(rec.verdict).toBe("PASS");
    rec.pass("a");
    expect(rec.verdict).toBe("PASS");
    rec.fail("b", "why");
    expect([rec.total, rec.failed, rec.verdict]).toEqual([2, 1, "FAIL"]);
    expect(rec.results[1]).toEqual({
      description: "b",
      pass: false,
      detail: "why",
    });
  });
});

describe("assertSent / assertReceived / assertNotSent", () => {
  const f = frames(
    line("Sent", '[2,"1","Heartbeat",{}]'),
    line("Received", '[2,"2","Reset",{}]'),
  );

  it("passes when the call exists in that direction and returns it", () => {
    const rec = new AssertRecorder();
    expect(assertSent(rec, f, "Heartbeat")?.uniqueId).toBe("1");
    expect(assertReceived(rec, f, "Reset")?.uniqueId).toBe("2");
    expect(rec.failed).toBe(0);
    expect(rec.results[0].description).toBe("Heartbeat.req sent");
  });

  it("fails with a detail naming the missing action", () => {
    const rec = new AssertRecorder();
    expect(assertSent(rec, f, "Reset")).toBeUndefined();
    expect(assertReceived(rec, f, "Heartbeat")).toBeUndefined();
    expect(rec.failed).toBe(2);
    expect(rec.results[0].detail).toContain("action=Reset");
  });

  it("assertNotSent fails only when the call is present", () => {
    const rec = new AssertRecorder();
    assertNotSent(rec, f, "Authorize");
    assertNotSent(rec, f, "Heartbeat");
    assertNotSent(rec, f, "Reset", "received");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false, false]);
  });
});

describe("assertResponseStatus (paired by uniqueId)", () => {
  it("checks the status of the answer to the call, not of the next result in the log", () => {
    const f = frames(
      line("Received", '[2,"A","Reset",{}]'),
      line("Received", '[2,"B","ClearCache",{}]'),
      line("Sent", '[3,"B",{"status":"Rejected"}]'),
      line("Sent", '[3,"A",{"status":"Accepted"}]'),
    );
    const rec = new AssertRecorder();
    assertResponseStatus(rec, f, "Reset", "Accepted");
    assertResponseStatus(rec, f, "ClearCache", "Rejected");
    assertResponseStatus(rec, f, "Reset", "Rejected");
    expect(rec.results.map((r) => r.pass)).toEqual([true, true, false]);
    expect(rec.results[2].detail).toContain(
      "expected status=Rejected, got status=Accepted",
    );
  });

  it("looks at sent calls when asked, and at a given occurrence", () => {
    const f = frames(
      line("Sent", '[2,"1","BootNotification",{}]'),
      line("Received", '[3,"1",{"status":"Pending"}]'),
      line("Sent", '[2,"2","BootNotification",{}]'),
      line("Received", '[3,"2",{"status":"Accepted"}]'),
    );
    const rec = new AssertRecorder();
    assertResponseStatus(rec, f, "BootNotification", "Pending", undefined, {
      direction: "sent",
    });
    assertResponseStatus(rec, f, "BootNotification", "Accepted", undefined, {
      direction: "sent",
      occurrence: 1,
    });
    assertResponseStatus(rec, f, "BootNotification", "Accepted", undefined, {
      direction: "sent",
      occurrence: 2,
    });
    expect(rec.results.map((r) => r.pass)).toEqual([true, true, false]);
    expect(rec.results[2].detail).toContain("occurrence 2");
  });

  it("fails on a missing call, a missing response and a CALLERROR", () => {
    const f = frames(
      line("Received", '[2,"A","Reset",{}]'),
      line("Received", '[2,"B","ClearCache",{}]'),
      line("Sent", '[4,"B","NotImplemented","no",{}]'),
    );
    const rec = new AssertRecorder();
    assertResponseStatus(rec, f, "Authorize", "Accepted");
    assertResponseStatus(rec, f, "Reset", "Accepted");
    assertResponseStatus(rec, f, "ClearCache", "Accepted");
    expect(rec.results.map((r) => r.pass)).toEqual([false, false, false]);
    expect(rec.results[0].detail).toContain("no received CALL found");
    expect(rec.results[1].detail).toContain(
      "no response frame found for uniqueId=A",
    );
    expect(rec.results[2].detail).toContain("got CALLERROR NotImplemented");
  });
});

describe("assertIdTagInfoStatus", () => {
  it("reads idTagInfo.status of the answer to a sent call (1.6 StartTransaction.conf / Authorize.conf)", () => {
    const f = frames(
      line("Sent", '[2,"1","Authorize",{}]'),
      line("Received", '[3,"1",{"idTagInfo":{"status":"Blocked"}}]'),
      line("Sent", '[2,"2","StartTransaction",{}]'),
      line("Received", '[3,"2",{"transactionId":1}]'),
    );
    const rec = new AssertRecorder();
    assertIdTagInfoStatus(rec, f, "Authorize", "Blocked", "auth blocked");
    assertIdTagInfoStatus(rec, f, "Authorize", "Accepted", "auth accepted");
    assertIdTagInfoStatus(
      rec,
      f,
      "StartTransaction",
      "Accepted",
      "no idTagInfo",
    );
    assertIdTagInfoStatus(rec, f, "Heartbeat", "Accepted", "no call");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false, false, false]);
    expect(rec.results[1].detail).toContain(
      "expected idTagInfo.status=Accepted, got status=Blocked",
    );
  });
});

describe("value and line assertions", () => {
  it("assertEq compares strictly and shows both values", () => {
    const rec = new AssertRecorder();
    assertEq(rec, 1, 1, "same");
    assertEq(rec, "1", 1, "type differs");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false]);
    expect(rec.results[1].detail).toBe("expected '1', got '1'");
  });

  it("assertTrue records the detail on failure only", () => {
    const rec = new AssertRecorder();
    assertTrue(rec, true, "ok", "unused");
    assertTrue(rec, false, "bad", "because");
    expect(rec.results[0].detail).toBeUndefined();
    expect(rec.results[1].detail).toBe("because");
  });

  it("assertNonEmpty includes the value in the passing description", () => {
    const rec = new AssertRecorder();
    assertNonEmpty(rec, "42", "id");
    assertNonEmpty(rec, "", "id");
    expect(rec.results[0].description).toBe("id (got '42')");
    expect(rec.results[1]).toMatchObject({
      pass: false,
      detail: "value was empty",
    });
  });

  const lines = [
    "boot",
    "status Available",
    "tx start",
    "status Charging",
    "tx stop",
  ];

  it("assertLineMatches / assertNoLineMatches scan raw lines", () => {
    const rec = new AssertRecorder();
    assertLineMatches(rec, lines, /tx start/, "has start");
    assertLineMatches(rec, lines, /reset/, "has reset");
    assertNoLineMatches(rec, lines, /reset/, "no reset");
    assertNoLineMatches(rec, lines, /tx stop/, "no stop");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false, true, false]);
    expect(rec.results[3].detail).toContain("tx stop");
  });

  it("assertLineOrder compares the first match of each pattern", () => {
    const rec = new AssertRecorder();
    assertLineOrder(rec, lines, /boot/, /tx stop/, "boot first");
    assertLineOrder(rec, lines, /tx stop/, /boot/, "stop first");
    assertLineOrder(rec, lines, /boot/, /nothing/, "missing B");
    assertLineOrder(rec, lines, /status/, /status/, "same line");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false, false, false]);
  });

  it("assertLineAfter looks after the LAST line of the reference pattern", () => {
    const rec = new AssertRecorder();
    assertLineAfter(
      rec,
      lines,
      /tx start/,
      /status Charging/,
      "charging after start",
    );
    assertLineAfter(
      rec,
      lines,
      /status Charging/,
      /status Available/,
      "available only before",
    );
    assertLineAfter(rec, lines, /status/, /tx stop/, "stop after last status");
    assertLineAfter(rec, lines, /nothing/, /tx stop/, "no reference");
    expect(rec.results.map((r) => r.pass)).toEqual([true, false, true, false]);
    expect(rec.results[3].detail).toContain("reference pattern not found");
  });
});
