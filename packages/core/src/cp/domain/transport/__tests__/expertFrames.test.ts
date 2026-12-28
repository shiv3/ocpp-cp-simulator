import { describe, expect, it } from "vitest";
import { OCPPMessageType } from "../../types/OcppTypes";
import {
  expertCall,
  expertCallError,
  expertCallResult,
  expertCallResultError,
  expertSend,
} from "../expertFrames";

// The expected strings are literals on purpose: they pin the exact bytes the
// simulator wrote with ocpp-rpc's encoders (key order, `{}` details).
describe("expert frames", () => {
  it.each([
    [
      "CALL",
      () => expertCall("m1", "Heartbeat", {}),
      '[2,"m1","Heartbeat",{}]',
    ],
    [
      "CALL with a nested payload, keys kept in insertion order",
      () => expertCall("m2", "Authorize", { idTag: "T", a: { z: 1, b: 2 } }),
      '[2,"m2","Authorize",{"idTag":"T","a":{"z":1,"b":2}}]',
    ],
    [
      "CALLRESULT",
      () => expertCallResult("m3", { status: "Accepted" }),
      '[3,"m3",{"status":"Accepted"}]',
    ],
    [
      "CALLRESULT with an undefined payload",
      () => expertCallResult("m4", undefined),
      '[3,"m4",null]',
    ],
    [
      "CALLERROR with details",
      () => expertCallError("m5", "InternalError", "boom", { reason: "disk" }),
      '[4,"m5","InternalError","boom",{"reason":"disk"}]',
    ],
    [
      "CALLERROR without details",
      () => expertCallError("m6", "NotImplemented", "no handler"),
      '[4,"m6","NotImplemented","no handler",{}]',
    ],
    [
      "CALLRESULTERROR with details",
      () =>
        expertCallResultError("m7", "FormatViolation", "bad", { field: "x" }),
      '[5,"m7","FormatViolation","bad",{"field":"x"}]',
    ],
    [
      "CALLRESULTERROR without details",
      () => expertCallResultError("m8", "FormatViolation", ""),
      '[5,"m8","FormatViolation","",{}]',
    ],
    [
      "SEND",
      () => expertSend("m9", "NotifyPeriodicEventStream", { id: 1, b: [2] }),
      '[6,"m9","NotifyPeriodicEventStream",{"id":1,"b":[2]}]',
    ],
  ])("encodes a %s byte for byte", (_name, encode, expected) => {
    expect(encode()).toBe(expected);
  });

  it("numbers the message types as OCPP-J does", () => {
    expect([
      OCPPMessageType.CALL,
      OCPPMessageType.CALLRESULT,
      OCPPMessageType.CALLERROR,
      OCPPMessageType.CALLRESULTERROR,
      OCPPMessageType.SEND,
    ]).toEqual([2, 3, 4, 5, 6]);
  });
});
