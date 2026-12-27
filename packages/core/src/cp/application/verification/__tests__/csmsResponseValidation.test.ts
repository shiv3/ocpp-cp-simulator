import { describe, expect, it } from "vitest";
import {
  validateCsmsResponses,
  responseViolationAssertion,
} from "../csmsResponseValidation";
import type { Frame } from "../ocpp";
import { ScenarioRunRecorder } from "../ScenarioRunRecorder";
import { InMemoryScenarioRunRepository } from "../ScenarioRunRepository";
import { LogType, Logger } from "../../../shared/Logger";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { Connector } from "../../../domain/connector/Connector";
import type { ScenarioDefinition } from "../../scenario/ScenarioTypes";

const V16 = "OCPP-1.6J";
const V201 = "OCPP-2.0.1";
const V21 = "OCPP-2.1";

function call(
  id: string,
  action: string,
  payload: unknown = {},
  direction: "sent" | "received" = "sent",
): Frame {
  return {
    kind: "call",
    direction,
    uniqueId: id,
    action,
    payload,
    timestamp: "t",
    raw: "",
  };
}
function result(id: string, payload: unknown): Frame {
  return {
    kind: "callresult",
    direction: "received",
    uniqueId: id,
    payload,
    timestamp: "t",
    raw: "",
  };
}
function error(id: string, code: string, details: unknown = {}): Frame {
  return {
    kind: "callerror",
    direction: "received",
    uniqueId: id,
    errorCode: code,
    errorDescription: "x",
    errorDetails: details,
    timestamp: "t",
    raw: "",
  };
}

const NOW = "2030-01-01T00:00:00.000Z";

describe("validateCsmsResponses (#1167)", () => {
  describe.each([
    {
      version: V16,
      boot: { status: "Accepted", currentTime: NOW, interval: 300 },
      missing: { status: "Accepted", currentTime: NOW },
      badEnum: { status: "Maybe", currentTime: NOW, interval: 300 },
      extra: { status: "Accepted", currentTime: NOW, interval: 300, extra: 1 },
      formCode: "FormationViolation",
      structureCode: "FormationViolation",
      otherSpelling: "FormatViolation",
      occCode: "OccurenceConstraintViolation",
    },
    {
      version: V201,
      boot: { status: "Accepted", currentTime: NOW, interval: 300 },
      missing: { status: "Accepted", currentTime: NOW },
      badEnum: { status: "Maybe", currentTime: NOW, interval: 300 },
      extra: { status: "Accepted", currentTime: NOW, interval: 300, extra: 1 },
      formCode: "FormatViolation",
      // Part 4 §4.3: "not conform the PDU structure" (the SDK's code).
      structureCode: "ProtocolError",
      otherSpelling: "FormationViolation",
      occCode: "OccurrenceConstraintViolation",
    },
    {
      version: V21,
      boot: { status: "Accepted", currentTime: NOW, interval: 300 },
      missing: { status: "Accepted", currentTime: NOW },
      badEnum: { status: "Maybe", currentTime: NOW, interval: 300 },
      extra: { status: "Accepted", currentTime: NOW, interval: 300, extra: 1 },
      formCode: "FormatViolation",
      // Part 4 §4.3: "not conform the PDU structure" (the SDK's code).
      structureCode: "ProtocolError",
      otherSpelling: "FormationViolation",
      occCode: "OccurrenceConstraintViolation",
    },
  ])("$version", (c) => {
    const run = (payload: unknown) =>
      validateCsmsResponses(
        [call("1", "BootNotification"), result("1", payload)],
        c.version,
      )!;

    it("accepts a valid answer", () => {
      const r = run(c.boot);
      expect(r.violations).toEqual([]);
      expect(r.checked).toBe(1);
    });

    it("flags a missing required field, with this version's code", () => {
      const [v] = run(c.missing).violations;
      expect(v).toMatchObject({
        kind: "schema",
        action: "BootNotification",
        uniqueId: "1",
        callRef: 0,
        frameRef: 1,
        violation: "occurrence",
        dialectCode: c.occCode,
      });
      expect(v.issues.join()).toContain("interval");
    });

    it("flags a value outside the enum", () => {
      const [v] = run(c.badEnum).violations;
      expect(v).toMatchObject({ kind: "schema", violation: "property" });
    });

    it("flags a field the schema forbids", () => {
      const [v] = run(c.extra).violations;
      expect(v).toMatchObject({
        kind: "schema",
        violation: "format",
        dialectCode: c.structureCode,
      });
    });

    it("accepts a CALLERROR with a known code and an object", () => {
      const r = validateCsmsResponses(
        [call("1", "Heartbeat"), error("1", c.formCode)],
        c.version,
      )!;
      expect(r.violations).toEqual([]);
      expect(r.checked).toBe(1);
    });

    it("flags an unknown CALLERROR code, naming the other spelling", () => {
      const r = validateCsmsResponses(
        [call("1", "Heartbeat"), error("1", c.otherSpelling)],
        c.version,
      )!;
      expect(r.violations).toHaveLength(1);
      expect(r.violations[0].kind).toBe("callerror_code");
      expect(r.violations[0].issues[0]).toContain("other OCPP version");
      const nonsense = validateCsmsResponses(
        [call("1", "Heartbeat"), error("1", "Boom")],
        c.version,
      )!;
      expect(nonsense.violations[0].issues[0]).toBe(
        'unknown error code "Boom"',
      );
    });

    it.each([[null], ["text"], [[1]]])(
      "flags CALLERROR details that are not an object (%j)",
      (details) => {
        const r = validateCsmsResponses(
          [call("1", "Heartbeat"), error("1", "InternalError", details)],
          c.version,
        )!;
        expect(r.violations.map((v) => v.kind)).toEqual(["callerror_details"]);
      },
    );
  });

  it("2.x-only and 1.6-only codes are told apart", () => {
    const frames = (code: string) => [call("1", "Heartbeat"), error("1", code)];
    expect(
      validateCsmsResponses(frames("RpcFrameworkError"), V16)!.violations,
    ).toHaveLength(1);
    expect(
      validateCsmsResponses(frames("RpcFrameworkError"), V201)!.violations,
    ).toEqual([]);
  });

  it("judges against the action of the CALL it answers, not of other traffic", () => {
    const r = validateCsmsResponses(
      [
        call("a", "Heartbeat"),
        call("b", "Authorize", { idTag: "x" }),
        result("b", { idTagInfo: { status: "Accepted" } }),
        result("a", { currentTime: NOW }),
      ],
      V16,
    )!;
    expect(r.violations).toEqual([]);
    expect(r.checked).toBe(2);
  });

  it("does not judge an answer whose CALL is unknown or already answered", () => {
    const r = validateCsmsResponses(
      [
        result("old", { garbage: true }),
        call("1", "Heartbeat"),
        result("1", { currentTime: NOW }),
        result("1", { garbage: true }),
      ],
      V16,
    )!;
    expect(r).toMatchObject({ checked: 1, unmatched: 2, violations: [] });
  });

  it("a repeated CALL id is judged against the latest CALL", () => {
    const r = validateCsmsResponses(
      [
        call("1", "Heartbeat"),
        call("1", "Authorize", { idTag: "x" }),
        result("1", { currentTime: NOW }),
      ],
      V16,
    )!;
    expect(r.violations).toHaveLength(1);
    expect(r.violations[0]).toMatchObject({ action: "Authorize", callRef: 1 });
  });

  it("ignores the CSMS's own CALLs and the station's answers to them", () => {
    const r = validateCsmsResponses(
      [
        call("1", "Reset", { type: "Soft" }, "received"),
        { ...result("1", { garbage: true }), direction: "sent" },
      ],
      V16,
    )!;
    expect(r).toMatchObject({ checked: 0, unmatched: 0, violations: [] });
  });

  it("lets an action with no bundled schema through", () => {
    const r = validateCsmsResponses(
      [call("1", "VendorThing"), result("1", { anything: 1 })],
      V16,
    )!;
    expect(r.violations).toEqual([]);
  });

  it("has nothing to judge on a version without JSON frames", () => {
    expect(validateCsmsResponses([], "OCPP-1.6S")).toBeNull();
  });

  it("redacts the excerpt and caps the lists", () => {
    const [v] = validateCsmsResponses(
      [
        call("1", "GetConfiguration"),
        result("1", {
          configurationKey: [
            { key: "AuthorizationKey", readonly: false, value: "TOPSECRET99" },
          ],
          extra: "y".repeat(500),
        }),
      ],
      V16,
    )!.violations;
    expect(JSON.stringify(v)).not.toContain("TOPSECRET99");
    expect(v.excerpt!.length).toBeLessThanOrEqual(201);
    expect(v.issues.length).toBeLessThanOrEqual(5);
  });

  it("never throws on a hostile frame", () => {
    const hostile = {
      kind: "callresult",
      direction: "received",
      uniqueId: "1",
      get payload(): unknown {
        throw new Error("boom");
      },
      timestamp: "",
      raw: "",
    } as unknown as Frame;
    expect(() =>
      validateCsmsResponses([call("1", "Heartbeat"), hostile], V16),
    ).not.toThrow();
  });
});

describe("responseViolationAssertion", () => {
  const report = (mode: "report" | "warning" | "failing", n = 1) => ({
    mode,
    checked: 1,
    unmatched: 0,
    violations: Array.from({ length: n }, (_, i) => ({
      kind: "schema" as const,
      action: "Heartbeat",
      uniqueId: String(i),
      frameRef: i + 1,
      callRef: i,
      issues: ["bad"],
    })),
  });
  it("is nothing in report mode or without violations", () => {
    expect(responseViolationAssertion(report("report"))).toBeNull();
    expect(responseViolationAssertion(report("failing", 0))).toBeNull();
  });
  it("is a failure in failing mode and a warning in warning mode", () => {
    expect(responseViolationAssertion(report("failing"))).toMatchObject({
      status: "failed",
      severity: "failure",
      frameRefs: [1],
    });
    expect(responseViolationAssertion(report("warning"))).toMatchObject({
      severity: "warning",
    });
  });
  it("lists a few violations and counts the rest", () => {
    const a = responseViolationAssertion(report("failing", 8))!;
    expect(a.detail).toContain("8 violation(s)");
    expect(a.detail).toContain("and 3 more");
    expect(a.frameRefs).toHaveLength(8);
  });
});

describe("ScenarioRunRecorder: the run result carries the violations", () => {
  function setup(ocppVersion = V16) {
    const logger = new Logger();
    const runs = new InMemoryScenarioRunRepository();
    const chargePoint = {
      id: "CP",
      logger,
      timeline: { endRun: () => {}, record: () => {} },
      connectors: new Map(),
    } as unknown as ChargePoint;
    const recorder = new ScenarioRunRecorder({
      chargePoint,
      runs,
      simulatorVersion: () => "test",
      ocppVersion: () => ocppVersion,
    });
    const connector = {
      id: 1,
      status: "Available",
      meterValue: 0,
      transaction: null,
    } as unknown as Connector;
    const wire = (text: string) => logger.info(text, LogType.WEBSOCKET);
    const finish = (
      mode?: "report" | "warning" | "failing",
      definition?: Partial<ScenarioDefinition>,
      answer = "{}", // a Heartbeat answer without currentTime
    ) => {
      recorder.begin("s", connector, mode ? { validateResponses: mode } : {});
      wire(`Sent: [2,"1","Heartbeat",{}]`);
      wire(`Received: [3,"1",${answer}]`);
      return recorder.finalize({
        scenarioId: "s",
        connectorId: 1,
        runId: "r",
        definition: {
          id: "s",
          name: "s",
          ...definition,
        } as ScenarioDefinition,
        executionState: "completed",
        blocked: false,
        errors: [],
        timeout: null,
      })!;
    };
    return { finish };
  }

  const okAssertion = [{ id: "a", type: "ocpp_sent", action: "Heartbeat" }];

  it("default: listed as information, the verdict stays", () => {
    const r = setup().finish(undefined, { assertions: okAssertion as never });
    expect(r.verdict).toBe("PASS");
    expect(r.assertions.map((a) => a.id)).toEqual(["a"]);
    expect(r.responseValidation).toMatchObject({
      mode: "report",
      checked: 1,
      violations: [{ action: "Heartbeat", frameRef: 1, callRef: 0 }],
    });
    // the references point at transcript entries
    expect(r.transcript[1]).toMatchObject({ seq: 1, kind: "callresult" });
  });

  it("failing: the run FAILs, and an assertion-less run too", () => {
    const withA = setup().finish("failing", {
      assertions: okAssertion as never,
    });
    expect(withA.verdict).toBe("FAIL");
    expect(withA.conformanceVerdict).toBe("FAIL");
    expect(withA.assertions.at(-1)).toMatchObject({
      id: "csms-response-schema",
      severity: "failure",
      frameRefs: [1],
    });
    expect(setup().finish("failing").verdict).toBe("FAIL");
  });

  it("warning: the run passes with a compatibility WARNING", () => {
    const r = setup().finish("warning", { assertions: okAssertion as never });
    expect(r.verdict).toBe("PASS");
    expect(r.compatibilityVerdict).toBe("WARNING");
  });

  it("validateCsmsResponses: false opts out, in every mode", () => {
    const r = setup().finish("failing", {
      assertions: okAssertion as never,
      validateCsmsResponses: false,
    });
    expect(r.verdict).toBe("PASS");
    expect(r.responseValidation).toBeUndefined();
  });

  it("a valid run has no violations and no extra assertion", () => {
    const r = setup().finish(
      "failing",
      { assertions: okAssertion as never },
      `{"currentTime":"${NOW}"}`,
    );
    expect(r.verdict).toBe("PASS");
    expect(r.assertions).toHaveLength(1);
    expect(r.responseValidation).toMatchObject({ checked: 1, violations: [] });
  });
});
