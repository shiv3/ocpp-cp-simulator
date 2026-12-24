import { describe, expect, it } from "vitest";

import {
  OCPP16_RPC_DIALECT,
  OCPP21_RPC_DIALECT,
  OCPP2X_RPC_DIALECT,
  UNREADABLE_MESSAGE_ID,
  decodeFrame,
  malformedFrameReply,
  type RpcDecodeError,
  type RpcDialect,
} from "@ocpp-cp-simulator/ocpp-rpc/index";
import {
  OCPPErrorCodeV16,
  OCPPErrorCodeV201,
} from "@ocpp-cp-simulator/ocpp/index";

function invalid(raw: string, dialect: RpcDialect = OCPP2X_RPC_DIALECT) {
  const decoded = decodeFrame(raw, { ocpp21: dialect.ocpp21MessageTypes });
  if (decoded.kind !== "invalid") throw new Error(`expected invalid: ${raw}`);
  return decoded;
}

const reply = (raw: string, dialect: RpcDialect = OCPP2X_RPC_DIALECT) =>
  malformedFrameReply(invalid(raw, dialect), dialect);

describe("malformedFrameReply (OCPP-J 4.2.3)", () => {
  it("answers a frame that is not JSON with message id -1, in the dialect's framework error", () => {
    expect(UNREADABLE_MESSAGE_ID).toBe("-1");
    expect(reply("{nope")).toBe(
      JSON.stringify([
        4,
        "-1",
        OCPPErrorCodeV201.RpcFrameworkError,
        "Message is not valid JSON",
        {},
      ]),
    );
  });

  it("1.6 has no RpcFrameworkError: it answers GenericError", () => {
    const frame = JSON.parse(reply("{nope", OCPP16_RPC_DIALECT) ?? "null");
    expect(frame[2]).toBe(OCPPErrorCodeV16.GenericError);
  });

  it.each([
    ["{}", "Message is not a JSON array"],
    ["[]", "MessageTypeId could not be read"],
    ['["2","m1","Heartbeat",{}]', "MessageTypeId could not be read"],
  ])(
    "%s gets a fixed description and the unreadable id when there is none",
    (raw, text) => {
      const frame = JSON.parse(reply(raw) ?? "null");
      expect(frame[0]).toBe(4);
      expect(frame[3]).toBe(text);
    },
  );

  it("answers a malformed CALL under its own message id", () => {
    const frame = JSON.parse(reply('[2,"m1","Heartbeat"]') ?? "null");
    expect(frame.slice(0, 2)).toEqual([4, "m1"]);
    expect(frame[3]).toBe("CALL does not have 4 elements");
    expect(JSON.parse(reply('[2,"m1",42,{}]') ?? "null")[3]).toBe(
      "Action could not be read",
    );
  });

  it("a CALL whose message id cannot be read is answered under -1", () => {
    const frame = JSON.parse(reply('[2,7,"Heartbeat",{}]') ?? "null");
    expect(frame[1]).toBe("-1");
    expect(frame[3]).toBe("MessageId could not be read");
  });

  it("ignores a frame of an unknown message type", () => {
    expect(reply('[7,"m1","X",{}]')).toBeNull();
    expect(reply('[1,"m1","X",{}]')).toBeNull();
  });

  it("never answers a malformed CALLRESULT or CALLERROR", () => {
    expect(reply('[3,"m1"]')).toBeNull();
    expect(reply('[3,"m1",{},{}]')).toBeNull();
    expect(reply('[4,"m1",42,"x"]')).toBeNull();
    expect(reply('[4,"m1","Generic"]')).toBeNull();
  });

  it("never answers a malformed CALLRESULTERROR or SEND on 2.1", () => {
    expect(reply('[5,"m1","FormatViolation"]', OCPP21_RPC_DIALECT)).toBeNull();
    expect(reply('[6,"m1","Action"]', OCPP21_RPC_DIALECT)).toBeNull();
  });

  it("on 1.6 and 2.0.1 a type 5 or 6 frame is an unknown type and is ignored", () => {
    expect(reply('[6,"m1","Action",{}]', OCPP2X_RPC_DIALECT)).toBeNull();
    expect(reply('[5,"m1","X","y",{}]', OCPP16_RPC_DIALECT)).toBeNull();
  });

  it("never echoes the received text, so the answer is always valid JSON", () => {
    const hostile = '[2,"m\\u0000\\"1","A\\nB"]\u2028';
    const out = reply(hostile);
    expect(() => JSON.parse(out ?? "")).not.toThrow();
    const err: RpcDecodeError = invalid("{" + "x".repeat(1000));
    const answer = malformedFrameReply(err, OCPP2X_RPC_DIALECT) ?? "";
    expect(answer.length).toBeLessThan(120);
  });

  it("always carries empty error details", () => {
    expect(JSON.parse(reply("[]") ?? "null")[4]).toEqual({});
  });
});
