import { describe, expect, it } from "vitest";
import { LogLevel, Logger } from "../../../../shared/Logger";
import { dispatchIncomingFrame } from "../wsNetworkSim";

/**
 * #1060: the simulator's inbound path answers a malformed frame with the
 * CALLERROR OCPP-J asks for, per version, and never hands it to the message
 * handler. The rules: docs/analyses/ocpp-protocol-stack.md#malformed-frames.
 */

function dispatch(raw: string, ocppVersion: string) {
  const replies: string[] = [];
  const handled: unknown[][] = [];
  const intercepted: unknown[][] = [];
  dispatchIncomingFrame(raw, {
    logger: new Logger(LogLevel.ERROR),
    ocppVersion,
    intercept: (frame) => {
      intercepted.push(frame);
      return false;
    },
    handler: () => (type, id, action, payload) =>
      handled.push([type, id, action, payload]),
    reply: (frame) => replies.push(frame),
  });
  return { replies, handled, intercepted };
}

/**
 * The verdicts are the SDK's (open-ocpp-stack/ocpp-ts#34): one row per
 * malformed frame, the CALLERROR each version owes or `null` for none. 1.6
 * ignores a frame it cannot read a message id from, and 1.6 answers a CALL of
 * the wrong arity with FormationViolation; 2.1 answers a malformed CALLRESULT
 * with a CALLRESULTERROR. docs/analyses/ocpp-protocol-stack.md#the-sdk-codec.
 */
const V16 = "OCPP-1.6J";
const V201 = "OCPP-2.0.1";
const V21 = "OCPP-2.1";
type Verdict = readonly [type: 4 | 5, id: string, code: string, text: string];
const rpc = (id: string, text: string, type: 4 | 5 = 4): Verdict => [
  type,
  id,
  "RpcFrameworkError",
  text,
];
const fv = (id: string, text: string): Verdict => [
  4,
  id,
  "FormationViolation",
  text,
];
const BAD_ID = "Message id is not a string of 1 to 36 characters";
const BAD_ACTION = "Action is not a non-empty string";
const arity = (got: number) => `Message type 2 expects 4 elements, got ${got}`;

/** raw, then the verdict on 1.6, on 2.x, and on 2.1 when it differs. */
const MALFORMED: readonly (readonly [
  raw: string,
  v16: Verdict | null,
  v2x: Verdict | null,
  v21?: Verdict | null,
])[] = [
  ["this is not json", null, rpc("-1", "Frame is not valid JSON")],
  ['{"a":1}', null, rpc("-1", "Frame is not a JSON array")],
  ['["2","m1","Heartbeat",{}]', null, null],
  ['[2,7,"Reset",{}]', null, rpc("-1", BAD_ID)],
  ['[2,"m1",42,{}]', fv("m1", BAD_ACTION), rpc("m1", BAD_ACTION)],
  ['[2,"m1","Reset"]', fv("m1", arity(3)), rpc("m1", arity(3))],
  [
    '[2,"m1","Reset",{},{}]',
    fv("m1", arity(5)),
    rpc("m1", 'Signed action is not a string ending with "-Signed"'),
  ],
  [
    '[2,"m1",{},"Reset-Signed",{}]',
    fv("m1", arity(5)),
    rpc("m1", "CALL does not have 4 elements"),
  ],
  ['[7,"m1","X",{}]', null, null],
  ['[1,"m1",{}]', null, null],
  [
    '[3,"m1",{},{}]',
    null,
    null,
    rpc("m1", "Message type 3 expects 3 elements, got 4", 5),
  ],
  ['[3,"",{}]', null, null, rpc("-1", BAD_ID, 5)],
  ['[4,"m1",42,"no",{}]', null, null],
];

describe.each([V16, V201, V21])("dispatchIncomingFrame on %s", (version) => {
  it.each(
    MALFORMED.map(([raw, v16, v2x, v21 = v2x]) => ({
      raw,
      verdict: version === V16 ? v16 : version === V21 ? v21 : v2x,
    })),
  )("answers $raw as the SDK says, never handling it", ({ raw, verdict }) => {
    const { replies, handled } = dispatch(raw, version);
    expect(replies).toEqual(verdict ? [JSON.stringify([...verdict, {}])] : []);
    expect(handled).toEqual([]);
  });

  it("hands a valid CALL to the handler and answers nothing itself", () => {
    const { replies, handled } = dispatch('[2,"m1","Reset",{}]', version);
    expect(replies).toEqual([]);
    expect(handled).toEqual([[2, "m1", "Reset", {}]]);
  });

  it("still offers a malformed 3- to 5-element array to the interceptor", () => {
    const { intercepted } = dispatch('[2,"m1","Reset"]', version);
    expect(intercepted).toEqual([[2, "m1", "Reset"]]);
  });

  // Review of #1745: the interceptor (#393) takes precedence over the SDK's
  // verdict and over the station's signed-CALL policy. Every malformed array
  // of 3 to 5 elements above, and a signed CALL, that it consumes is neither
  // answered nor handled.
  it.each(
    MALFORMED.map(([raw]) => raw)
      .filter((raw) => {
        const value: unknown = (() => {
          try {
            return JSON.parse(raw);
          } catch {
            return undefined;
          }
        })();
        return Array.isArray(value) && value.length >= 3 && value.length <= 5;
      })
      .concat('[2,"m1",{},"Reset-Signed",{}]'),
  )("lets the interceptor consume %s before any verdict", (raw) => {
    const replies: string[] = [];
    const handled: unknown[][] = [];
    const intercepted: unknown[][] = [];
    dispatchIncomingFrame(raw, {
      logger: new Logger(LogLevel.ERROR),
      ocppVersion: version,
      intercept: (frame) => {
        intercepted.push(frame);
        return true;
      },
      handler: () => (type, id, action, payload) =>
        handled.push([type, id, action, payload]),
      reply: (frame) => replies.push(frame),
    });
    expect(intercepted).toEqual([JSON.parse(raw)]);
    expect(replies).toEqual([]);
    expect(handled).toEqual([]);
  });

  it("logs an interceptor that throws and does not let it escape", () => {
    const logger = new Logger(LogLevel.ERROR);
    const replies: string[] = [];
    const handled: unknown[][] = [];
    expect(() =>
      dispatchIncomingFrame('[2,"m1","Reset",{}]', {
        logger,
        ocppVersion: version,
        intercept: () => {
          throw new Error("interceptor broke");
        },
        handler: () => (type, id, action, payload) =>
          handled.push([type, id, action, payload]),
        reply: (frame) => replies.push(frame),
      }),
    ).not.toThrow();
    expect(logger.getLogs().join("\n")).toContain(
      "Error parsing message: Error: interceptor broke",
    );
    expect(replies).toEqual([]);
    expect(handled).toEqual([]);
  });
});

// Review of #1745 (after #1817): a refused but readable CALL goes to the
// handler inside the same exception boundary as a valid one.
describe.each([V201, V21])(
  "dispatchIncomingFrame and a throwing handler on %s",
  (version) => {
    it.each([
      ["a valid CALL", '[2,"m1","Reset",{"type":"Immediate"}]'],
      ["a CALL with a scalar payload", '[2,"m1","Reset",42]'],
    ])("logs the throw on %s and does not let it escape", (_name, raw) => {
      const logger = new Logger(LogLevel.ERROR);
      const replies: string[] = [];
      let called = 0;
      expect(() =>
        dispatchIncomingFrame(raw, {
          logger,
          ocppVersion: version,
          intercept: () => false,
          handler: () => () => {
            called += 1;
            throw new Error("handler broke");
          },
          reply: (frame) => replies.push(frame),
        }),
      ).not.toThrow();
      expect(called).toBe(1);
      expect(logger.getLogs().join("\n")).toContain(
        "Error parsing message: Error: handler broke",
      );
      expect(replies).toEqual([]);
    });
  },
);

describe("dispatchIncomingFrame and the OCPP 2.1 message types", () => {
  it.each(["OCPP-1.6J", "OCPP-2.0.1"])(
    "ignores SEND and CALLRESULTERROR on %s, unknown types there",
    (version) => {
      for (const raw of [
        '[6,"m1","NotifyPeriodicEventStream",{}]',
        '[5,"m1","FormatViolation","bad",{}]',
      ]) {
        const { replies, handled } = dispatch(raw, version);
        expect(replies).toEqual([]);
        expect(handled).toEqual([]);
      }
    },
  );

  it.each([
    '[6,"m1","",{}]',
    '[6,"m1","NotifyPeriodicEventStream"]',
    '[5,"m1","FormatViolation",7]',
  ])("never answers a malformed 2.1 SEND or CALLRESULTERROR %s", (raw) => {
    const { replies, handled } = dispatch(raw, "OCPP-2.1");
    expect(replies).toEqual([]);
    expect(handled).toEqual([]);
  });

  it("still hands a 2.1 SEND to the handler, unanswered", () => {
    const raw = '[6,"m1","NotifyPeriodicEventStream",{}]';
    const { replies, handled } = dispatch(raw, "OCPP-2.1");
    expect(replies).toEqual([]);
    expect(handled).toEqual([[6, "m1", "NotifyPeriodicEventStream", {}]]);
  });
});
