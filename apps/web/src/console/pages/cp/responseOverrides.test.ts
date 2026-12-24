import { describe, expect, it } from "vitest";

import {
  armedFrom,
  buildOverrideRequest,
  describeAnswer,
  FORM_MAX_DELAY_MS,
  overrideUsedBy,
  spendOne,
  withArmed,
  type OverrideFormState,
} from "./responseOverrides";

const form = (patch: Partial<OverrideFormState> = {}): OverrideFormState => ({
  action: "Reset",
  kind: "status",
  status: "Rejected",
  payloadText: '{ "status": "Accepted" }',
  errorCode: "NotSupported",
  errorDescription: "",
  delayText: "",
  repeat: "once",
  timesText: "2",
  ...patch,
});

describe("buildOverrideRequest", () => {
  it("builds a one-shot status answer", () => {
    expect(buildOverrideRequest(form())).toEqual({
      request: { action: "Reset", mode: "status", status: "Rejected" },
    });
  });

  it("builds a CALLRESULT with the parsed payload, any JSON value", () => {
    expect(
      buildOverrideRequest(form({ kind: "callResult", payloadText: "[1]" })),
    ).toEqual({
      request: { action: "Reset", mode: "callResult", payload: [1] },
    });
    expect(
      buildOverrideRequest(form({ kind: "callResult", payloadText: "{" })),
    ).toEqual({ problemKey: "cpPanels.overrides.notJson" });
  });

  it("builds a CALLERROR and needs its code", () => {
    expect(
      buildOverrideRequest(
        form({
          kind: "callError",
          errorCode: " InternalError ",
          errorDescription: "boom",
        }),
      ),
    ).toEqual({
      request: {
        action: "Reset",
        mode: "callError",
        errorCode: "InternalError",
        errorDescription: "boom",
      },
    });
    expect(
      buildOverrideRequest(form({ kind: "callError", errorCode: "" })),
    ).toEqual({ problemKey: "cpPanels.overrides.noErrorCode" });
  });

  it("adds a delay to any answer but noAnswer, within the RPC's 25000 ms", () => {
    expect(buildOverrideRequest(form({ delayText: "1500" }))).toEqual({
      request: {
        action: "Reset",
        mode: "status",
        status: "Rejected",
        delayMs: 1500,
      },
    });
    expect(
      buildOverrideRequest(form({ delayText: String(FORM_MAX_DELAY_MS + 1) })),
    ).toEqual({
      problemKey: "cpPanels.overrides.badDelay",
      values: { max: 25_000 },
    });
    expect(buildOverrideRequest(form({ delayText: "-1" }))).toMatchObject({
      problemKey: "cpPanels.overrides.badDelay",
    });
    expect(
      buildOverrideRequest(form({ kind: "noAnswer", delayText: "abc" })),
    ).toEqual({ request: { action: "Reset", mode: "noAnswer" } });
  });

  it("needs a delay for the late normal answer", () => {
    expect(buildOverrideRequest(form({ kind: "delay" }))).toEqual({
      problemKey: "cpPanels.overrides.delayRequired",
    });
    expect(
      buildOverrideRequest(form({ kind: "delay", delayText: "20000" })),
    ).toEqual({ request: { action: "Reset", mode: "delay", delayMs: 20000 } });
  });

  it("maps the repeat choice to times / persistent", () => {
    expect(
      buildOverrideRequest(form({ repeat: "count", timesText: "3" })),
    ).toMatchObject({ request: { times: 3 } });
    expect(
      buildOverrideRequest(form({ repeat: "count", timesText: "0" })),
    ).toEqual({ problemKey: "cpPanels.overrides.badTimes" });
    expect(buildOverrideRequest(form({ repeat: "persistent" }))).toMatchObject({
      request: { persistent: true },
    });
  });
});

describe("the armed list", () => {
  it("replaces an action's override when armed again, newest first", () => {
    const a = armedFrom({ action: "Reset", mode: "noAnswer" }, 1);
    const b = armedFrom({ action: "ClearCache", mode: "noAnswer" }, 2);
    const a2 = armedFrom({ action: "Reset", mode: "delay", delayMs: 5 }, 3);
    const list = withArmed(withArmed(withArmed([], a), b), a2);
    expect(list.map((e) => [e.action, e.armedAt])).toEqual([
      ["Reset", 3],
      ["ClearCache", 2],
    ]);
  });

  it("spends one use per answer and drops a used-up entry", () => {
    const list = [
      armedFrom({ action: "Reset", mode: "noAnswer", times: 2 }, 1),
      armedFrom(
        { action: "ClearCache", mode: "noAnswer", persistent: true },
        1,
      ),
    ];
    const once = spendOne(list, "Reset");
    expect(once.map((e) => e.remaining)).toEqual([1, Infinity]);
    expect(spendOne(once, "Reset").map((e) => e.action)).toEqual([
      "ClearCache",
    ]);
    expect(spendOne(list, "ClearCache")[1]!.remaining).toBe(Infinity);
  });

  it("recognises the engine's override log lines", () => {
    expect(
      overrideUsedBy(
        '[CP-1] Response override: Reset → { status: "Rejected" }',
      ),
    ).toBe("Reset");
    expect(
      overrideUsedBy("Response override: Reset answer delayed 500 ms"),
    ).toBe("Reset");
    expect(
      overrideUsedBy(
        "Response override armed for GetLocalListVersion cannot be honoured (its response is not { status }); answering normally",
      ),
    ).toBe("GetLocalListVersion");
    expect(overrideUsedBy("Received Reset")).toBeNull();
  });

  it("describes the answer for the list", () => {
    expect(
      describeAnswer({
        action: "Reset",
        mode: "status",
        status: "Rejected",
        delayMs: 500,
      }),
    ).toBe("Rejected (+500 ms)");
    expect(
      describeAnswer({ action: "Reset", mode: "delay", delayMs: 900 }),
    ).toBe("900 ms");
    expect(describeAnswer({ action: "Reset", mode: "noAnswer" })).toBe("");
  });
});
