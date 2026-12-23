import { describe, expect, it } from "vitest";
import { getOcppCallCatalog } from "../codec/ocppCallCatalog";
import {
  StationMessaging,
  type StationMessagingHost,
} from "../../../domain/charge-point/StationMessaging";
import { OcppCallRejectedError } from "../../../domain/errors/OcppCallErrors";
import type { RawFrameRequest } from "../../../domain/types/OcppCall";
import { RngStreams } from "../../../shared/rng";

// Refusals of the expert OCPP call and the OCPP 2.1 SEND message
// (StationMessaging.sendOcppCall / sendOcppSend), on a fake host: nothing
// refused may reach the outbox or the socket. The wire behaviour of the
// accepted cases is in ocppCall.bun.test.ts and v21SendMessage.bun.test.ts.

function build(version: string) {
  const calls: unknown[] = [];
  const frames: RawFrameRequest[] = [];
  const catalog = getOcppCallCatalog(version);
  const rng = new RngStreams("t-top20");
  const host = {
    chargePoint: {
      getConnector: () => undefined,
      sendOcppCall: () => Promise.reject(new Error("not used")),
      rng: (name: string) => rng.stream("CP", name),
    },
    callCatalog: () => catalog,
    clock: () => {
      throw new Error("not used");
    },
    engine: () => {
      throw new Error("not used");
    },
    logger: () => {
      throw new Error("not used");
    },
    ocppVersion: () => version,
    outbox: () => ({
      sendOcppCall: (req: unknown) => {
        calls.push(req);
        return Promise.resolve({ kind: "callResult", payload: {} });
      },
    }),
    rawFrames: () =>
      catalog === null
        ? null
        : {
            send: (req: RawFrameRequest) => {
              frames.push(req);
              return Promise.resolve({ replies: [] });
            },
          },
  } as unknown as StationMessagingHost;
  return { messaging: new StationMessaging(host), calls, frames };
}

async function rejection(p: Promise<unknown>): Promise<OcppCallRejectedError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(OcppCallRejectedError);
  return err as OcppCallRejectedError;
}

const NOT_OBJECTS: Array<[string, unknown]> = [
  ["an array", []],
  ["null", null],
  ["a string", '{"id":1}'],
  ["a number", 1],
];

describe("sendOcppSend refusals", () => {
  // SEND is an OCPP 2.1 RPC message type (2.1 Part 2 NotifyPeriodicEventStream:
  // "This message uses the RPC framework message type SEND"); OCPP-J 1.6 and
  // 2.0.1 define only CALL, CALLRESULT and CALLERROR.
  it.each(["OCPP-1.6J", "OCPP-2.0.1"])(
    "a %s station refuses SEND as unsupported_action and writes nothing",
    async (version) => {
      const { messaging, frames } = build(version);
      const err = await rejection(
        messaging.sendOcppSend({ action: "NotifyPeriodicEventStream" }),
      );
      expect(err.reason).toBe("unsupported_action");
      expect(err.message).toMatch(/OCPP 2\.1 only/);
      expect(frames).toEqual([]);
    },
  );

  it("a SOAP station refuses SEND as unsupported_transport", async () => {
    const { messaging } = build("OCPP-1.6S");
    const err = await rejection(
      messaging.sendOcppSend({ action: "NotifyPeriodicEventStream" }),
    );
    expect(err.reason).toBe("unsupported_transport");
  });

  // Doc comment of sendOcppSend: the payload is a JSON object; only the
  // schema check is waived by skipValidation.
  it.each(NOT_OBJECTS)(
    "a payload that is %s is refused as invalid_payload, even with skipValidation",
    async (_label, payload) => {
      const { messaging, frames } = build("OCPP-2.1");
      for (const skipValidation of [false, true]) {
        const err = await rejection(
          messaging.sendOcppSend({
            action: "NotifyPeriodicEventStream",
            payload: payload as Record<string, unknown>,
            skipValidation,
          }),
        );
        expect(err.reason).toBe("invalid_payload");
      }
      expect(frames).toEqual([]);
    },
  );

  it("a schema-invalid object is refused unless skipValidation is set", async () => {
    const { messaging, frames } = build("OCPP-2.1");
    const err = await rejection(
      messaging.sendOcppSend({
        action: "NotifyPeriodicEventStream",
        payload: { id: -1 },
      }),
    );
    expect(err.reason).toBe("invalid_payload");
    expect(frames).toEqual([]);
    const sent = await messaging.sendOcppSend({
      action: "NotifyPeriodicEventStream",
      payload: { id: -1 },
      skipValidation: true,
    });
    expect(frames).toHaveLength(1);
    // [6, messageId, action, payload], OCPP 2.1 RPC framework SEND
    expect(JSON.parse(frames[0].frame)).toEqual([
      6,
      sent.messageId,
      "NotifyPeriodicEventStream",
      { id: -1 },
    ]);
    // nothing is awaited from the CSMS
    expect(frames[0].waitMs).toBe(0);
  });

  it("without a payload the schema-valid default is sent", async () => {
    const { messaging, frames } = build("OCPP-2.1");
    await messaging.sendOcppSend({ action: "NotifyPeriodicEventStream" });
    const [, , , payload] = JSON.parse(frames[0].frame) as unknown[];
    expect(
      getOcppCallCatalog("OCPP-2.1")!.validate(
        "NotifyPeriodicEventStream",
        payload,
      ),
    ).toBeNull();
  });
});

describe("sendOcppCall refusals", () => {
  it("a SOAP station refuses expert calls as unsupported_transport", async () => {
    const { messaging, calls } = build("OCPP-1.5");
    const err = await rejection(
      messaging.sendOcppCall({ action: "Heartbeat", payload: {} }),
    );
    expect(err.reason).toBe("unsupported_transport");
    expect(calls).toEqual([]);
  });

  // Doc comment of sendOcppCall: checked outside the schema, so
  // skipValidation cannot waive it.
  it.each(NOT_OBJECTS)(
    "a payload that is %s is refused as invalid_payload, even with skipValidation",
    async (_label, payload) => {
      const { messaging, calls } = build("OCPP-2.0.1");
      const err = await rejection(
        messaging.sendOcppCall({
          action: "Heartbeat",
          payload: payload as Record<string, unknown>,
          skipValidation: true,
        }),
      );
      expect(err.reason).toBe("invalid_payload");
      expect(calls).toEqual([]);
    },
  );

  it("an action that is not station-initiated on the version is refused and names the allowed ones", async () => {
    const { messaging, calls } = build("OCPP-1.6J");
    // RemoteStartTransaction is CSMS-initiated (OCPP 1.6 section 5.11);
    // NotifyReport does not exist in 1.6.
    for (const action of ["RemoteStartTransaction", "NotifyReport"]) {
      const err = await rejection(
        messaging.sendOcppCall({ action, payload: {} }),
      );
      expect(err.reason).toBe("unsupported_action");
      expect(err.message).toContain("Heartbeat");
    }
    expect(calls).toEqual([]);
  });

  it("without a payload the action's schema-valid default goes to the outbox", async () => {
    const { messaging, calls } = build("OCPP-2.0.1");
    await messaging.sendOcppCall({ action: "Heartbeat" });
    expect(calls).toEqual([{ action: "Heartbeat", payload: {} }]);
  });
});

describe("sendCallResultError", () => {
  // OCPP 2.1 Part 2 FR.06 (2.1): an invalid response is answered with an RPC
  // Framework CALLRESULTERROR, a message type earlier versions do not have.
  it.each(["OCPP-1.6J", "OCPP-2.0.1"])(
    "a %s station refuses it as unsupported_action and writes nothing",
    async (version) => {
      const { messaging, frames } = build(version);
      const err = await rejection(
        messaging.sendCallResultError({ messageId: "m1" }),
      );
      expect(err.reason).toBe("unsupported_action");
      expect(frames).toEqual([]);
    },
  );

  it("needs the id of the CALL that was answered", async () => {
    const { messaging, frames } = build("OCPP-2.1");
    const err = await rejection(
      messaging.sendCallResultError({ messageId: "" }),
    );
    expect(err.reason).toBe("invalid_payload");
    expect(frames).toEqual([]);
  });

  it("writes [5, messageId, errorCode, errorDescription, errorDetails] and awaits nothing", async () => {
    const { messaging, frames } = build("OCPP-2.1");
    const out = await messaging.sendCallResultError({
      messageId: "m1",
      errorCode: "FormatViolation",
      errorDescription: "bad",
      errorDetails: { field: "status" },
    });
    expect(JSON.parse(frames[0].frame)).toEqual([
      5,
      "m1",
      "FormatViolation",
      "bad",
      { field: "status" },
    ]);
    expect(frames[0].waitMs).toBe(0);
    expect(out).toEqual({ sentFrame: frames[0].frame, messageId: "m1" });
  });
});
