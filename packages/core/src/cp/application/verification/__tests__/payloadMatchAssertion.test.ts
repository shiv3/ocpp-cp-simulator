import { describe, expect, it } from "vitest";
import { evaluateAssertions } from "../ScenarioAssertions";
import type { Frame } from "../ocpp";
import type { AssertionSpec } from "../../scenario/ScenarioTypes";
import {
  deepPartialMatch,
  firstPartialMismatch,
} from "../../../../scenario/deepPartialMatch";

// Schema 1.14: `payload_match` with `of: "response"` reads the CALLRESULT
// that answered the CALL, not the CALL itself.

const ts = "2026-12-24T00:00:00.000Z";
const call = (
  direction: "sent" | "received",
  uniqueId: string,
  action: string,
  payload: unknown,
): Frame => ({
  kind: "call",
  direction,
  uniqueId,
  action,
  payload,
  timestamp: ts,
  raw: "",
});
const answer = (
  direction: "sent" | "received",
  uniqueId: string,
  payload: unknown,
): Frame => ({
  kind: "callresult",
  direction,
  uniqueId,
  payload,
  timestamp: ts,
  raw: "",
});

const frames: Frame[] = [
  call("sent", "a1", "Authorize", {
    idToken: { idToken: "T1", type: "ISO14443" },
  }), // 0
  answer("received", "a1", {
    idTokenInfo: {
      status: "Accepted",
      groupIdToken: { idToken: "G1", type: "Central" },
      evseId: [1, 2],
    },
  }), // 1
  call("sent", "a2", "Authorize", {
    idToken: { idToken: "T2", type: "ISO14443" },
  }), // 2
  answer("received", "a2", {
    idTokenInfo: {
      status: "Accepted",
      groupIdToken: { idToken: "G2", type: "Central" },
    },
  }), // 3
  call("sent", "h1", "Heartbeat", {}), // 4
  {
    kind: "callerror",
    direction: "received",
    uniqueId: "h1",
    errorCode: "InternalError",
    errorDescription: "x",
    errorDetails: {},
    timestamp: ts,
    raw: "",
  } as Frame, // 5
  call("sent", "n1", "NotifyReport", { requestId: 1 }), // 6 (never answered)
  call("received", "g1", "GetConfiguration", { key: ["AuthorizationKey"] }), // 7
  answer("sent", "g1", {
    configurationKey: [
      { key: "AuthorizationKey", readonly: false, value: "s3cr3t-value" },
    ],
  }), // 8
];

const run = (spec: Partial<AssertionSpec>) =>
  evaluateAssertions(
    [{ id: "a", type: "payload_match", ...spec } as AssertionSpec],
    frames,
  )[0];

describe("payload_match of response (schema 1.14)", () => {
  it("passes when the answer holds the subset, and points at the CALL and the answer", () => {
    const r = run({
      action: "Authorize",
      of: "response",
      payload: {
        idTokenInfo: { groupIdToken: { idToken: "G1" }, evseId: [1, 2] },
      },
    });
    expect(r.status).toBe("passed");
    expect(r.frameRefs).toEqual([0, 1]);
    expect(r.description).toBe("Authorize answer payload matches");
  });

  it("does not read the CALL: a subset of the request fails against the answer", () => {
    const spec = {
      action: "Authorize",
      payload: { idToken: { idToken: "T1" } },
    };
    expect(run(spec).status).toBe("passed");
    const r = run({ ...spec, of: "response" });
    expect(r.status).toBe("failed");
    expect(r.detail).toContain("field idToken is missing");
  });

  it("names the field that differs, with both values", () => {
    const r = run({
      action: "Authorize",
      of: "response",
      payload: { idTokenInfo: { groupIdToken: { idToken: "OTHER" } } },
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      'answer to Authorize (uniqueId=a1): field idTokenInfo.groupIdToken.idToken: expected "OTHER", got "G1"',
    );
    expect(r.frameRefs).toEqual([0, 1]);
  });

  it("names array items and length differences", () => {
    expect(
      run({
        action: "Authorize",
        of: "response",
        payload: { idTokenInfo: { evseId: [1, 3] } },
      }).detail,
    ).toContain("field idTokenInfo.evseId[1]: expected 3, got 2");
    expect(
      run({
        action: "Authorize",
        of: "response",
        payload: { idTokenInfo: { evseId: [1] } },
      }).detail,
    ).toContain(
      "field idTokenInfo.evseId: expected an array of 1 item(s), got 2: [1,2]",
    );
  });

  it("picks the CALL by occurrence, and 'any' passes when one answer matches", () => {
    const payload = { idTokenInfo: { groupIdToken: { idToken: "G2" } } };
    expect(run({ action: "Authorize", of: "response", payload }).status).toBe(
      "failed",
    );
    const second = run({
      action: "Authorize",
      of: "response",
      payload,
      occurrence: 1,
    });
    expect(second.status).toBe("passed");
    expect(second.frameRefs).toEqual([2, 3]);
    const any = run({
      action: "Authorize",
      of: "response",
      payload,
      occurrence: "any",
    });
    expect(any.status).toBe("passed");
    expect(any.frameRefs).toEqual([2, 3]);
    const none = run({
      action: "Authorize",
      of: "response",
      payload: { idTokenInfo: { status: "Blocked" } },
      occurrence: "any",
    });
    expect(none.status).toBe("failed");
    expect(none.detail).toContain(
      "none of the answers to the 2 sent Authorize CALL(s)",
    );
    expect(none.detail).toContain("field idTokenInfo.status");
    expect(none.frameRefs).toEqual([0, 1, 2, 3]);
  });

  it("fails on a CALLERROR, on no answer and on no CALL", () => {
    expect(
      run({ action: "Heartbeat", of: "response", payload: {} }).detail,
    ).toContain("got CALLERROR InternalError");
    expect(
      run({ action: "NotifyReport", of: "response", payload: {} }).detail,
    ).toContain("no answer to NotifyReport");
    expect(
      run({ action: "BootNotification", of: "response", payload: {} }).detail,
    ).toBe("no sent CALL found for action=BootNotification (occurrence 0)");
  });

  it("reads the station's answer to a CSMS call with direction received, and redacts secrets in the detail", () => {
    const r = run({
      action: "GetConfiguration",
      direction: "received",
      of: "response",
      payload: {
        configurationKey: [{ key: "AuthorizationKey", value: "guess" }],
      },
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toContain("field configurationKey[0].value");
    expect(r.detail).not.toContain("s3cr3t-value");
    expect(r.detail).not.toContain("guess");
  });

  it("of call is the default behaviour", () => {
    const spec = {
      action: "Authorize",
      payload: { idToken: { idToken: "T1" } },
    };
    expect(run({ ...spec, of: "call" })).toEqual(run(spec));
  });

  it("flags a malformed of, of on another type, and a non-object payload", () => {
    const bad = run({
      action: "Authorize",
      of: "answer" as never,
      payload: {},
    });
    expect(bad.status).toBe("failed");
    expect(bad.detail).toBe(
      `payload_match 'of' must be "call" or "response", got "answer"`,
    );
    const other = evaluateAssertions(
      [
        {
          id: "x",
          type: "response_status",
          action: "Authorize",
          status: "Accepted",
          of: "response",
        } as AssertionSpec,
      ],
      frames,
    )[0];
    expect(other.status).toBe("failed");
    expect(other.detail).toBe(
      "'of' is only supported by payload_match, not response_status",
    );
    expect(
      run({ action: "Authorize", of: "response", payload: [1] as never })
        .detail,
    ).toBe("payload_match requires 'payload' to be an object");
  });
});

describe("firstPartialMismatch", () => {
  it("is undefined exactly when deepPartialMatch holds", () => {
    const values: unknown[] = [
      null,
      1,
      "a",
      [],
      [1],
      [1, { a: 1 }],
      {},
      { a: 1 },
      { a: { b: [1, 2] } },
      { a: { b: [1, 3] }, c: null },
      { a: [] },
    ];
    for (const s of values) {
      for (const a of values) {
        expect(firstPartialMismatch(s, a) === undefined).toBe(
          deepPartialMatch(s, a),
        );
      }
    }
  });
});

describe("payload_match bounds: $match values and occurrence all (schema 1.14)", () => {
  const gv = (id: string, n: number): Frame =>
    call("received", id, "GetVariables", {
      getVariableData: Array.from({ length: n }, (_, i) => ({
        component: { name: "C" },
        variable: { name: `V${i}` },
      })),
    });
  const bounded: Frame[] = [gv("g1", 2), gv("g2", 4), gv("g3", 5)];
  const runOn = (fs: Frame[], spec: Partial<AssertionSpec>) =>
    evaluateAssertions(
      [{ id: "b", type: "payload_match", ...spec } as AssertionSpec],
      fs,
    )[0];

  it("a matcher value bounds an array, and occurrence all names the first CALL over the bound", () => {
    const spec = {
      action: "GetVariables",
      direction: "received" as const,
      payload: { getVariableData: { $match: { maxItems: 4 } } },
    };
    expect(runOn(bounded, spec).status).toBe("passed");
    expect(runOn(bounded, { ...spec, occurrence: 2 }).status).toBe("failed");
    const all = runOn(bounded, { ...spec, occurrence: "all" });
    expect(all.status).toBe("failed");
    expect(all.detail).toBe(
      "1 of the 3 received GetVariables CALL(s) did not match; first: GetVariables (uniqueId=g3): field getVariableData: expected ≤ 4 items, got " +
        JSON.stringify(
          (bounded[2] as { payload: { getVariableData: unknown } }).payload
            .getVariableData,
        ).slice(0, 120) +
        "...",
    );
    expect(all.frameRefs).toEqual([2]);
    const ok = runOn(bounded, {
      ...spec,
      occurrence: "all",
      payload: { getVariableData: { $match: { minItems: 1, maxItems: 5 } } },
    });
    expect(ok.status).toBe("passed");
    expect(ok.frameRefs).toEqual([0, 1, 2]);
  });

  it("occurrence all fails when there is no such CALL", () => {
    expect(
      runOn(bounded, { action: "SetVariables", payload: {}, occurrence: "all" })
        .detail,
    ).toBe("no sent CALL found for action=SetVariables");
  });

  it("matchers hold in answers too, and exists false matches an absent key", () => {
    expect(
      run({
        action: "Authorize",
        of: "response",
        occurrence: "all",
        payload: {
          idTokenInfo: {
            status: { $match: { in: ["Accepted", "Blocked"] } },
            cacheExpiryDateTime: { $match: { exists: false } },
          },
        },
      }).status,
    ).toBe("passed");
    const r = run({
      action: "Authorize",
      of: "response",
      occurrence: "all",
      payload: { idTokenInfo: { evseId: { $match: { exists: true } } } },
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      "1 of the 2 sent Authorize CALL(s) did not match; first: answer to Authorize (uniqueId=a2): field idTokenInfo.evseId: expected exists, got nothing (missing)",
    );
  });

  it("a malformed matcher fails the assertion with its reason", () => {
    const r = runOn(bounded, {
      action: "GetVariables",
      direction: "received",
      payload: { getVariableData: { $match: { maxItems: -1 } } },
    });
    expect(r.status).toBe("failed");
    expect(r.detail).toBe(
      'payload_match: $match: "maxItems" takes a whole number of at least 0, got -1',
    );
  });

  it("firstPartialMismatch agrees with deepPartialMatch when matchers count", () => {
    const opts = { matchers: true };
    const subsets: unknown[] = [
      { a: { $match: { maxItems: 1 } } },
      { a: { $match: { exists: false } } },
      { a: { $match: { gte: 2 } } },
      [{ $match: { in: [1, 2] } }],
    ];
    const actuals: unknown[] = [
      {},
      { a: [] },
      { a: [1, 2] },
      { a: 3 },
      [1],
      [3],
    ];
    for (const s of subsets) {
      for (const a of actuals) {
        expect(firstPartialMismatch(s, a, "", opts) === undefined).toBe(
          deepPartialMatch(s, a, opts),
        );
      }
    }
    // Without the option a matcher is a literal object, as before.
    expect(deepPartialMatch({ a: { $match: { exists: false } } }, {})).toBe(
      false,
    );
  });
});
