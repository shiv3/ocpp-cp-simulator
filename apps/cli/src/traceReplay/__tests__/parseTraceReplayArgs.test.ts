import { describe, expect, it } from "vitest";
import { parseTraceReplayArgs } from "../parseTraceReplayArgs";

const ok = (argv: string[]) => {
  const r = parseTraceReplayArgs(argv);
  if (!r.ok) throw new Error(r.message);
  return r.args;
};
const bad = (argv: string[]) => {
  const r = parseTraceReplayArgs(argv);
  if (r.ok) throw new Error("expected an error");
  return r.message;
};

describe("parseTraceReplayArgs", () => {
  it("takes the file and the CSMS and defaults the rest", () => {
    expect(ok(["t.jsonl", "--csms", "ws://h/ocpp"])).toEqual({
      file: "t.jsonl",
      csms: "ws://h/ocpp",
      speed: 1,
      keepTimestamps: false,
      raw: false,
      onUnexpectedCall: "not-implemented",
      replyTimeoutMs: 30000,
      settleMs: 2000,
      csmsCallTimeoutMs: 10000,
      connectTimeoutMs: 10000,
      json: false,
      maxShown: 20,
    });
  });

  it("reads every option", () => {
    const a = ok([
      "-",
      "--csms",
      "wss://h/x",
      "--cp-id",
      "CP1",
      "--identity",
      "CP9",
      "--ocpp-version",
      "2.0.1",
      "--speed",
      "2.5",
      "--max-gap",
      "500",
      "--keep-timestamps",
      "--raw",
      "--on-unexpected-call",
      "fail",
      "--reply-timeout",
      "100",
      "--settle",
      "0",
      "--csms-call-timeout",
      "500",
      "--basic-auth-user",
      "u",
      "--basic-auth-pass",
      "p",
      "--json",
      "--trace-output",
      "out.jsonl",
    ]);
    expect(a).toMatchObject({
      file: "-",
      cpId: "CP1",
      identity: "CP9",
      ocppVersion: "2.0.1",
      speed: 2.5,
      maxGapMs: 500,
      keepTimestamps: true,
      raw: true,
      onUnexpectedCall: "fail",
      replyTimeoutMs: 100,
      settleMs: 0,
      csmsCallTimeoutMs: 500,
      basicAuthUser: "u",
      basicAuthPass: "p",
      json: true,
      traceOutput: "out.jsonl",
    });
  });

  it("--no-wait and --speed 0 both mean no waiting", () => {
    expect(ok(["t", "--csms", "ws://h", "--no-wait"]).speed).toBe(0);
    expect(ok(["t", "--csms", "ws://h", "--speed", "0"]).speed).toBe(0);
  });

  it("rejects bad input with the usage", () => {
    expect(bad(["--csms", "ws://h"])).toContain("trace file is required");
    expect(bad(["t"])).toContain("--csms");
    expect(bad(["t", "--csms", "http://h"])).toContain("ws://");
    expect(bad(["t", "--csms", "ws://h", "--speed", "-1"])).toContain(
      "--speed",
    );
    expect(bad(["t", "--csms", "ws://h", "--speed"])).toContain("--speed");
    expect(bad(["t", "--csms", "ws://h", "--ocpp-version", "1.5"])).toContain(
      "--ocpp-version",
    );
    expect(
      bad(["t", "--csms", "ws://h", "--on-unexpected-call", "x"]),
    ).toContain("--on-unexpected-call");
    expect(bad(["t", "--csms", "ws://h", "--nope"])).toContain(
      "unknown option",
    );
    expect(bad(["t", "u", "--csms", "ws://h"])).toContain(
      "unexpected argument",
    );
    expect(bad(["--help"])).toMatch(/^Usage:/);
  });
});
