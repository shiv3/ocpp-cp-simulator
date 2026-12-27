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
const rpc = (type: 4 | 5, id: string, text: string): Verdict => [
  type,
  id,
  "RpcFrameworkError",
  text,
];

const MALFORMED: readonly (readonly [
  raw: string,
  verdicts: Readonly<Record<string, Verdict | null>>,
])[] = [
  [
    "this is not json",
    {
      [V16]: null,
      [V201]: rpc(4, "-1", "Frame is not valid JSON"),
      [V21]: rpc(4, "-1", "Frame is not valid JSON"),
    },
  ],
  [
    '{"a":1}',
    {
      [V16]: null,
      [V201]: rpc(4, "-1", "Frame is not a JSON array"),
      [V21]: rpc(4, "-1", "Frame is not a JSON array"),
    },
  ],
  ['["2","m1","Heartbeat",{}]', { [V16]: null, [V201]: null, [V21]: null }],
  [
    '[2,7,"Reset",{}]',
    {
      [V16]: null,
      [V201]: rpc(4, "-1", "Message id is not a string of 1 to 36 characters"),
      [V21]: rpc(4, "-1", "Message id is not a string of 1 to 36 characters"),
    },
  ],
  [
    '[2,"m1",42,{}]',
    {
      [V16]: [
        4,
        "m1",
        "FormationViolation",
        "Action is not a non-empty string",
      ],
      [V201]: rpc(4, "m1", "Action is not a non-empty string"),
      [V21]: rpc(4, "m1", "Action is not a non-empty string"),
    },
  ],
  [
    '[2,"m1","Reset"]',
    {
      [V16]: [
        4,
        "m1",
        "FormationViolation",
        "Message type 2 expects 4 elements, got 3",
      ],
      [V201]: rpc(4, "m1", "Message type 2 expects 4 elements, got 3"),
      [V21]: rpc(4, "m1", "Message type 2 expects 4 elements, got 3"),
    },
  ],
  [
    '[2,"m1","Reset",{},{}]',
    {
      [V16]: [
        4,
        "m1",
        "FormationViolation",
        "Message type 2 expects 4 elements, got 5",
      ],
      [V201]: rpc(
        4,
        "m1",
        'Signed action is not a string ending with "-Signed"',
      ),
      [V21]: rpc(
        4,
        "m1",
        'Signed action is not a string ending with "-Signed"',
      ),
    },
  ],
  ['[7,"m1","X",{}]', { [V16]: null, [V201]: null, [V21]: null }],
  ['[1,"m1",{}]', { [V16]: null, [V201]: null, [V21]: null }],
  [
    '[3,"m1",{},{}]',
    {
      [V16]: null,
      [V201]: null,
      [V21]: rpc(5, "m1", "Message type 3 expects 3 elements, got 4"),
    },
  ],
  [
    '[3,"",{}]',
    {
      [V16]: null,
      [V201]: null,
      [V21]: rpc(5, "-1", "Message id is not a string of 1 to 36 characters"),
    },
  ],
  ['[4,"m1",42,"no",{}]', { [V16]: null, [V201]: null, [V21]: null }],
];

describe.each([V16, V201, V21])("dispatchIncomingFrame on %s", (version) => {
  it.each(MALFORMED)(
    "answers %s as the SDK says, never handling it",
    (raw, verdicts) => {
      const { replies, handled } = dispatch(raw, version);
      const verdict = verdicts[version];
      expect(replies).toEqual(
        verdict ? [JSON.stringify([...verdict, {}])] : [],
      );
      expect(handled).toEqual([]);
    },
  );

  it("hands a valid CALL to the handler and answers nothing itself", () => {
    const { replies, handled } = dispatch('[2,"m1","Reset",{}]', version);
    expect(replies).toEqual([]);
    expect(handled).toEqual([[2, "m1", "Reset", {}]]);
  });

  it("still offers a malformed 3- to 5-element array to the interceptor", () => {
    const { intercepted } = dispatch('[2,"m1","Reset"]', version);
    expect(intercepted).toEqual([[2, "m1", "Reset"]]);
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
