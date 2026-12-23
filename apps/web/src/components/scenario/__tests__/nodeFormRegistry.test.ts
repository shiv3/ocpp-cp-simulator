import { describe, expect, it } from "vitest";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import {
  ScenarioFlowNodeType,
  ScenarioNodeType,
  type ScenarioNodeData,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import {
  NODE_FORM_REGISTRY,
  meterValueFormToNodeData,
  meterValueNodeDataToForm,
} from "../forms/nodeFormRegistry";
import type { NodeFormData } from "../forms/types";

function expectFormRoundTrip(type: ScenarioNodeType, formData: NodeFormData) {
  const entry = NODE_FORM_REGISTRY[type];
  const saved = entry.formToNodeData(formData);
  expect(entry.nodeDataToForm(saved)).toEqual(formData);
}

function expectUnknownFieldsDropped(
  type: ScenarioNodeType,
  nodeData: ScenarioNodeData,
) {
  const entry = NODE_FORM_REGISTRY[type];
  const saved = entry.formToNodeData(
    entry.nodeDataToForm({
      ...nodeData,
      progress: { remaining: 1, total: 2 },
      currentValue: 12345,
      runtimeOnly: "drop me",
    } as unknown as ScenarioNodeData),
  );

  expect(saved).not.toHaveProperty("progress");
  expect(saved).not.toHaveProperty("currentValue");
  expect(saved).not.toHaveProperty("runtimeOnly");
}

describe("NODE_FORM_REGISTRY", () => {
  it("has an entry for every ScenarioNodeType and ScenarioFlowNodeType", () => {
    expect(Object.keys(NODE_FORM_REGISTRY).sort()).toEqual(
      [
        ...Object.values(ScenarioNodeType),
        ...Object.values(ScenarioFlowNodeType),
      ].sort(),
    );
  });

  it("round-trips every MeterValue form field and drops runtime fields", () => {
    const formData: NodeFormData = {
      label: "Meter",
      description: "all meter fields",
      value: 2500,
      sendMessage: true,
      autoIncrement: true,
      outputKw: 44,
      maxChargeKwh: 18,
      incrementInterval: 5,
      incrementAmount: 61.11,
      stopMode: "evSettings",
      maxTime: 120,
      maxValue: 18000,
      useCurve: true,
      curvePoints: [
        { time: 0, value: 0 },
        { time: 30, value: 5000 },
      ],
      autoCalculateInterval: false,
    };

    expect(
      meterValueNodeDataToForm(meterValueFormToNodeData(formData)),
    ).toEqual(formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.METER_VALUE,
      meterValueFormToNodeData(formData),
    );
  });

  it("keeps a statusChange allowInvalidTransition, and adds none (schema 1.11, #618)", () => {
    expectFormRoundTrip(ScenarioNodeType.STATUS_CHANGE, {
      label: "S",
      status: OCPPStatus.Finishing,
      allowInvalidTransition: true,
    });
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.STATUS_CHANGE];
    expect(
      entry.formToNodeData(
        entry.nodeDataToForm({ label: "S", status: OCPPStatus.Charging }),
      ),
    ).toEqual({ label: "S", status: OCPPStatus.Charging });
  });

  it("round-trips hidden Transaction fields and drops runtime fields", () => {
    const formData: NodeFormData = {
      label: "Start Tx",
      description: "with hidden EV metadata",
      action: "start",
      tagId: "TAG-123",
      batteryCapacityKwh: 77.7,
      initialSoc: 23.5,
    };

    expectFormRoundTrip(ScenarioNodeType.TRANSACTION, formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.TRANSACTION,
      NODE_FORM_REGISTRY[ScenarioNodeType.TRANSACTION].formToNodeData(formData),
    );
  });

  it("round-trips form-less DataTransfer fields and drops runtime fields", () => {
    const formData: NodeFormData = {
      label: "Vendor ping",
      description: "form-less node still preserves known config",
      vendorId: "com.example",
      messageId: "diag",
      data: '{"hello":true}',
    };

    expectFormRoundTrip(ScenarioNodeType.DATA_TRANSFER, formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.DATA_TRANSFER,
      NODE_FORM_REGISTRY[ScenarioNodeType.DATA_TRANSFER].formToNodeData(
        formData,
      ),
    );
  });

  it("round-trips form-less StatusNotification fields and drops runtime fields", () => {
    const formData: NodeFormData = {
      label: "Fault with vendor code",
      description: "currently no extra UI",
      status: OCPPStatus.Faulted,
      errorCode: "GroundFailure",
      info: "relay opened",
      vendorErrorCode: "GF-7",
      vendorId: "acme",
      connectorId: 2,
    };

    expectFormRoundTrip(ScenarioNodeType.STATUS_NOTIFICATION, formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.STATUS_NOTIFICATION,
      NODE_FORM_REGISTRY[ScenarioNodeType.STATUS_NOTIFICATION].formToNodeData(
        formData,
      ),
    );
  });

  it("round-trips an ocppCall node and drops runtime fields (#389)", () => {
    const formData: NodeFormData = {
      label: "Faulted",
      action: "StatusNotification",
      payload: { connectorId: 1, errorCode: "NoError", status: "Faulted" },
      skipValidation: true,
      applyResponse: false,
    };
    expectFormRoundTrip(ScenarioNodeType.OCPP_CALL, formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.OCPP_CALL,
      NODE_FORM_REGISTRY[ScenarioNodeType.OCPP_CALL].formToNodeData(formData),
    );
  });

  it("keeps and edits withinMs on an ocppCall node (schema 1.14)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.OCPP_CALL];
    const authored = {
      label: "Heartbeat",
      action: "Heartbeat",
      payload: {},
      withinMs: 250,
    } as unknown as ScenarioNodeData;
    // Opening and saving the node unchanged keeps the bound...
    expect(entry.formToNodeData(entry.nodeDataToForm(authored))).toEqual(
      authored,
    );
    // ...editing it changes it, and clearing the field removes it.
    const form = entry.nodeDataToForm(authored);
    expect(
      (entry.formToNodeData({ ...form, withinMs: 0 }) as { withinMs?: number })
        .withinMs,
    ).toBe(0);
    expect(
      entry.formToNodeData({ ...form, withinMs: undefined }),
    ).not.toHaveProperty("withinMs");
    expectFormRoundTrip(ScenarioNodeType.OCPP_CALL, {
      label: "Heartbeat",
      action: "Heartbeat",
      payload: {},
      withinMs: 250,
    });
  });

  it.each([["fast"], [-5], [true]])(
    "keeps an invalid withinMs %j through the form instead of dropping it",
    (withinMs) => {
      const entry = NODE_FORM_REGISTRY[ScenarioNodeType.OCPP_CALL];
      const authored = {
        label: "Heartbeat",
        action: "Heartbeat",
        payload: {},
        withinMs,
      } as unknown as ScenarioNodeData;
      expect(entry.formToNodeData(entry.nodeDataToForm(authored))).toEqual(
        authored,
      );
    },
  );

  it.each([
    ["an array", [], "[]"],
    ["null", null, "null"],
    ["a number", 3, "3"],
    ["unparsed text", '{"a":', '{"a":'],
  ])(
    "keeps %s authored as an ocppCall payload as its text, never as {} (#389)",
    (_label, payload, saved) => {
      const entry = NODE_FORM_REGISTRY[ScenarioNodeType.OCPP_CALL];
      const data = entry.formToNodeData({
        label: "Call",
        action: "Heartbeat",
        payload,
      }) as unknown as { payload: unknown };
      expect(data.payload).toBe(saved);
    },
  );

  it("round-trips callResponse nodes of every kind and drops runtime fields (#566)", () => {
    const forms: NodeFormData[] = [
      {
        label: "Answer",
        kind: "result",
        payload: { requestId: { $from: "call.payload.requestId" } },
        skipValidation: true,
      },
      {
        label: "Refuse",
        kind: "error",
        errorCode: "NotSupported",
        errorDescription: "no",
      },
      { label: "Silence", kind: "none" },
    ];
    for (const formData of forms) {
      expectFormRoundTrip(ScenarioNodeType.CALL_RESPONSE, formData);
      expectUnknownFieldsDropped(
        ScenarioNodeType.CALL_RESPONSE,
        NODE_FORM_REGISTRY[ScenarioNodeType.CALL_RESPONSE].formToNodeData(
          formData,
        ),
      );
    }
  });

  it("round-trips a useBehavior node (#566)", () => {
    const formData: NodeFormData = { label: "Use", behaviorId: "my-behavior" };
    expectFormRoundTrip(ScenarioNodeType.USE_BEHAVIOR, formData);
    expectUnknownFieldsDropped(
      ScenarioNodeType.USE_BEHAVIOR,
      NODE_FORM_REGISTRY[ScenarioNodeType.USE_BEHAVIOR].formToNodeData(
        formData,
      ),
    );
  });

  it("round-trips useBehavior params and mode (#654)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.USE_BEHAVIOR];
    expectFormRoundTrip(ScenarioNodeType.USE_BEHAVIOR, {
      label: "Tune",
      behaviorId: "default.firmware",
      params: { stepMs: 500, failAt: "DownloadFailed" },
    });
    expectFormRoundTrip(ScenarioNodeType.USE_BEHAVIOR, {
      label: "Off",
      behaviorId: "default.firmware",
      mode: "disable",
    });
    // "use" is the default and stays out of the file; a disabled node has no params.
    expect(
      entry.formToNodeData({ behaviorId: "x", mode: "use" } as NodeFormData),
    ).not.toHaveProperty("mode");
    expect(
      entry.formToNodeData({
        behaviorId: "x",
        mode: "disable",
        params: { a: 1 },
      } as NodeFormData),
    ).not.toHaveProperty("params");
    // A node saved before 1.6 is unchanged.
    expect(
      entry.formToNodeData(
        entry.nodeDataToForm({
          label: "u",
          behaviorId: "x",
        } as ScenarioNodeData),
      ),
    ).toEqual({ label: "u", behaviorId: "x" });
  });

  describe("csmsCallTrigger behavior (#566)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.CSMS_CALL_TRIGGER];

    it("keeps the default observe absent so saved scenarios are unchanged", () => {
      const legacy = { label: "w", action: "Reset", timeout: 5 };
      const saved = entry.formToNodeData(
        entry.nodeDataToForm(legacy as unknown as ScenarioNodeData),
      );
      expect(saved).toEqual(legacy);
      for (const behavior of [undefined, "observe", "junk"]) {
        const data = entry.formToNodeData({
          label: "w",
          action: "Reset",
          behavior,
          onBusy: { kind: "none" },
        });
        expect(data).not.toHaveProperty("behavior");
        expect(data).not.toHaveProperty("onBusy");
      }
    });

    it("round-trips replace with onBusy", () => {
      const formData: NodeFormData = {
        label: "w",
        action: "Reset",
        behavior: "replace",
        onBusy: { kind: "error", errorCode: "GenericError" },
      };
      expectFormRoundTrip(ScenarioNodeType.CSMS_CALL_TRIGGER, formData);
      const bare = entry.formToNodeData({
        label: "w",
        action: "Reset",
        behavior: "replace",
      });
      expect(bare).toHaveProperty("behavior", "replace");
      expect(bare).not.toHaveProperty("onBusy");
    });
  });

  describe("csmsCallTrigger hook (#1166)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.CSMS_CALL_TRIGGER];
    const authored = {
      label: "w",
      action: "Reset",
      hook: "reset_soft",
    } as unknown as ScenarioNodeData;

    it("keeps the hook when a node is opened and saved unchanged", () => {
      expect(entry.formToNodeData(entry.nodeDataToForm(authored))).toEqual(
        authored,
      );
    });

    it("edits the hook, and an emptied field removes it", () => {
      const form = entry.nodeDataToForm(authored);
      expect(
        entry.formToNodeData({ ...form, hook: "reset_hard" }),
      ).toHaveProperty("hook", "reset_hard");
      expect(entry.formToNodeData({ ...form, hook: "" })).not.toHaveProperty(
        "hook",
      );
      expect(
        entry.formToNodeData({ label: "w", action: "Reset" }),
      ).not.toHaveProperty("hook");
    });
  });

  it("round-trips the lifecycle nodes and drops runtime fields (#654)", () => {
    const forms: Array<[ScenarioNodeType, NodeFormData]> = [
      [
        ScenarioNodeType.NOTIFY,
        { label: "N", kind: "logStatus", status: "Uploaded", requestId: 7 },
      ],
      [
        ScenarioNodeType.NOTIFY,
        {
          label: "N",
          kind: "signedFirmwareStatus",
          status: "Installed",
          requestId: { $from: "call.payload.requestId" },
        },
      ],
      [
        ScenarioNodeType.NOTIFY,
        { label: "N", kind: "diagnosticsStatus", status: "Idle" },
      ],
      [
        ScenarioNodeType.SWITCH,
        {
          label: "S",
          value: { $from: "state.mode" },
          cases: ["a", 1, true, null, { x: 1 }],
        },
      ],
      [
        ScenarioNodeType.CHOICE,
        {
          label: "C",
          options: [{ weight: 3, label: "likely" }, { weight: 0.5 }, {}],
        },
      ],
      [
        ScenarioNodeType.SET_STATE,
        { label: "T", key: "attempts_1", value: { $from: "call.action" } },
      ],
      [ScenarioNodeType.SET_STATE, { label: "T", key: "n", value: 0 }],
    ];
    for (const [type, formData] of forms) {
      expectFormRoundTrip(type, formData);
      expectUnknownFieldsDropped(
        type,
        NODE_FORM_REGISTRY[type].formToNodeData(formData),
      );
    }
  });

  it("keeps malformed switch cases and non-object options as authored", () => {
    const sw = NODE_FORM_REGISTRY[ScenarioNodeType.SWITCH];
    const cases = { a: 1 };
    const swData = sw.formToNodeData(
      sw.nodeDataToForm({ label: "S", value: 1, cases } as never),
    ) as unknown as { cases: unknown };
    expect(swData.cases).toEqual(cases);
    const ch = NODE_FORM_REGISTRY[ScenarioNodeType.CHOICE];
    const chData = ch.formToNodeData(
      ch.nodeDataToForm({
        label: "C",
        options: [null, { weight: 2 }],
      } as never),
    ) as unknown as { options: unknown[] };
    expect(chData.options).toEqual([null, { weight: 2 }]);
  });

  it("keeps the delay extensions out of a plain delay (#654)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.DELAY];
    const plain = entry.formToNodeData({
      label: "D",
      delaySeconds: 3,
      until: "",
    } as NodeFormData);
    expect(plain).toEqual({ label: "D", delaySeconds: 3 });
    expectFormRoundTrip(ScenarioNodeType.DELAY, {
      label: "D",
      delaySeconds: 3,
      until: "2026-01-01T09:00:00Z",
      jitterSeconds: 1.5,
    });
    expect(
      entry.formToNodeData({
        label: "D",
        delaySeconds: 3,
        jitterSeconds: -1,
      } as NodeFormData),
    ).not.toHaveProperty("jitterSeconds");
  });

  it("answers accepted / rejected with no payload, error or validation flag (#654)", () => {
    const entry = NODE_FORM_REGISTRY[ScenarioNodeType.CALL_RESPONSE];
    for (const kind of ["accepted", "rejected"]) {
      const saved = entry.formToNodeData({
        label: "R",
        kind,
        payload: { a: 1 },
        errorCode: "GenericError",
        skipValidation: true,
      } as NodeFormData);
      expect(saved).toEqual({ label: "R", kind });
      expectFormRoundTrip(ScenarioNodeType.CALL_RESPONSE, { label: "R", kind });
    }
  });
});
