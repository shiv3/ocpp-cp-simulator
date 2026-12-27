import { describe, expect, it } from "bun:test";
import { startMockCsms } from "./mockCsms";
import { answerEverythingElse, bootedChargePoint } from "./stationHarness";

/**
 * #1060: a station answers the malformed frames a CSMS sends with the
 * CALLERROR OCPP-J asks for, on the wire, and ignores the ones no answer is
 * due for. The rules: docs/analyses/ocpp-protocol-stack.md#malformed-frames.
 */

/**
 * The verdicts are the SDK's (`@open-ocpp-stack/ocpp-ts/wire`, docs/ocpp-j-codec.md):
 * a 1.6 frame that is not JSON gets no answer (1.6 has no id to answer with),
 * a CALL of the wrong arity is a FormationViolation in 1.6, and a 2.1
 * CALLRESULT of the wrong arity is answered with a CALLRESULTERROR.
 */
type Expected = {
  notJson: unknown[] | null;
  arity: unknown[];
  resultArity: unknown[] | null;
};
const VERSIONS: ReadonlyArray<readonly [string, Expected]> = [
  [
    "OCPP-1.6J",
    {
      notJson: null,
      arity: [
        4,
        "w1",
        "FormationViolation",
        "Message type 2 expects 4 elements, got 3",
        {},
      ],
      resultArity: null,
    },
  ],
  [
    "OCPP-2.0.1",
    {
      notJson: [4, "-1", "RpcFrameworkError", "Frame is not valid JSON", {}],
      arity: [
        4,
        "w1",
        "RpcFrameworkError",
        "Message type 2 expects 4 elements, got 3",
        {},
      ],
      resultArity: null,
    },
  ],
  [
    "OCPP-2.1",
    {
      notJson: [4, "-1", "RpcFrameworkError", "Frame is not valid JSON", {}],
      arity: [
        4,
        "w1",
        "RpcFrameworkError",
        "Message type 2 expects 4 elements, got 3",
        {},
      ],
      resultArity: [
        5,
        "u2",
        "RpcFrameworkError",
        "Message type 3 expects 3 elements, got 4",
        {},
      ],
    },
  ],
];

describe("malformed frames from the CSMS (#1060)", () => {
  for (const [version, expected] of VERSIONS) {
    it(`${version}: answers what is due and nothing else`, async () => {
      const csms = startMockCsms();
      try {
        const cp = await bootedChargePoint(
          csms,
          `CP-MALFORMED-${version}`,
          version,
        );
        const stopAnswering = answerEverythingElse(csms, []);
        const answerTo = (id: string) => (frame: unknown[]) =>
          (frame[0] === 4 || frame[0] === 5) && frame[1] === id;
        try {
          const from = csms.received.length;
          csms.sendText("this is not json");
          if (expected.notJson) {
            expect(await csms.waitForFrame(answerTo("-1"))).toEqual(
              expected.notJson,
            );
          }

          csms.sendText('[2,"w1","Reset"]');
          expect(await csms.waitForFrame(answerTo("w1"))).toEqual(
            expected.arity,
          );

          csms.sendText('[3,"u2",{},{}]');
          if (expected.resultArity) {
            expect(await csms.waitForFrame(answerTo("u2"))).toEqual(
              expected.resultArity,
            );
          }

          // No answer is due for these; a CALL sent after them is answered,
          // and by then every answer the frames above got has arrived. The
          // answers are compared as a multiset: whatever id an unexpected one
          // carries ("", "-1", an echoed one), it is counted.
          csms.sendText('[7,"u1","X",{}]');
          csms.sendText('[4,"u3",42,"no",{}]');
          csms.sendText('[2,"probe","NoSuchAction",{}]');
          await csms.waitForFrame(answerTo("probe"));
          const answers = csms.received
            .slice(from)
            .filter(
              (frame) =>
                (frame[0] === 3 || frame[0] === 4 || frame[0] === 5) &&
                frame[1] !== "probe",
            );
          const due = [expected.notJson, expected.arity, expected.resultArity]
            .filter((frame) => frame !== undefined && frame !== null)
            .map((frame) => JSON.stringify(frame));
          expect(answers.map((frame) => JSON.stringify(frame)).sort()).toEqual(
            due.sort(),
          );
        } finally {
          stopAnswering();
          cp.disconnect();
        }
      } finally {
        await csms.stop();
      }
    });
  }
});
