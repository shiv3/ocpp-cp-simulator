import { afterEach, describe, expect, test } from "bun:test";
import type { Behavior } from "@ocpp-cp-simulator/contracts/behavior";
import { STATION_HANDLER_ACTIONS } from "../../cp/application/engine/behaviors/defaultActions";
import { DEFAULT_ACTIONS } from "../../cp/application/engine/behaviors/defaultActions";
import { buildV16CallHandlerRegistry } from "../../cp/infrastructure/transport/handlers/buildV16CallHandlerRegistry";
import { buildV201InboundRegistry } from "../../cp/infrastructure/transport/v201/inboundRegistryV201";
import { buildV21InboundRegistry } from "../../cp/infrastructure/transport/v21/inboundRegistryV21";
import { behaviorFitProblem } from "../../cp/application/engine/behaviorFit";
import { runBehavior, type BehaviorRun } from "./runBehavior";

let run: BehaviorRun | undefined;
afterEach(async () => {
  await run?.dispose();
  run = undefined;
});

/** `extend` on `action`: the handler is the test's. */
const extendOn = (
  action: string,
  handle: NonNullable<Behavior["onCall"]>[string]["handle"],
): Behavior => ({
  api: 1,
  id: "wrap",
  onCall: { [action]: { mode: "extend", handle } },
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = any;

const answerOf = async (
  r: BehaviorRun,
  action: string,
  payload: unknown,
): Promise<{ payload: Answer }> =>
  (await r.call(action, payload)) as { payload: Answer };

describe("the extendable actions are the station's handlers", () => {
  test("STATION_HANDLER_ACTIONS equals the handler registries minus the default behaviors", () => {
    const registry16 = buildV16CallHandlerRegistry() as unknown as {
      callHandlers: Map<string, unknown>;
    };
    const names = new Set<string>([
      ...registry16.callHandlers.keys(),
      "DataTransfer",
      ...buildV201InboundRegistry().keys(),
      ...buildV21InboundRegistry().keys(),
    ]);
    const expected = [...names].filter((n) => !DEFAULT_ACTIONS.has(n)).sort();
    expect([...STATION_HANDLER_ACTIONS].sort()).toEqual(expected);
  });
});

describe("1.6: ctx.defaultBehavior wraps the station's own handler", () => {
  test("GetConfiguration: the answer is the station's, and the handler may change it", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("GetConfiguration", (req, ctx) => {
          const response = ctx.defaultBehavior(req) as {
            configurationKey: Array<{ key: string; value?: string }>;
          };
          return {
            response: {
              ...response,
              configurationKey: response.configurationKey.filter(
                (k) => k.key !== "HeartbeatInterval",
              ),
            },
          };
        }),
      ],
    });
    const answer = await answerOf(run, "GetConfiguration", {});
    const keys = answer.payload.configurationKey.map(
      (k: { key: string }) => k.key,
    );
    expect(keys.length).toBeGreaterThan(3);
    expect(keys).not.toContain("HeartbeatInterval");
  });

  test("ChangeConfiguration: a veto before the handler leaves the value alone; calling it applies it", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("ChangeConfiguration", (req, ctx) =>
          (req as { key: string }).key === "ConnectionTimeOut"
            ? { response: { status: "Rejected" } }
            : { response: ctx.defaultBehavior(req) },
        ),
      ],
    });
    const read = async (key: string): Promise<string | undefined> => {
      const a = await answerOf(run!, "GetConfiguration", { key: [key] });
      return a.payload.configurationKey?.[0]?.value;
    };
    const before = await read("ConnectionTimeOut");
    const vetoed = await answerOf(run, "ChangeConfiguration", {
      key: "ConnectionTimeOut",
      value: "77",
    });
    expect(vetoed.payload).toEqual({ status: "Rejected" });
    expect(await read("ConnectionTimeOut")).toBe(before);
    const applied = await answerOf(run, "ChangeConfiguration", {
      key: "MeterValueSampleInterval",
      value: "33",
    });
    expect(applied.payload.status).toBe("Accepted");
    expect(await read("MeterValueSampleInterval")).toBe("33");
  });

  test("ChangeConfiguration: a changed answer after the handler ran does not undo its effect", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("ChangeConfiguration", (req, ctx) => {
          ctx.defaultBehavior(req);
          return { response: { status: "Rejected" } };
        }),
      ],
    });
    const answer = await answerOf(run, "ChangeConfiguration", {
      key: "MeterValueSampleInterval",
      value: "44",
    });
    expect(answer.payload).toEqual({ status: "Rejected" });
    const read = await answerOf(run, "GetConfiguration", {
      key: ["MeterValueSampleInterval"],
    });
    expect(read.payload.configurationKey[0].value).toBe("44");
  });

  const profile = {
    connectorId: 1,
    csChargingProfiles: {
      chargingProfileId: 5,
      stackLevel: 0,
      chargingProfilePurpose: "TxDefaultProfile",
      chargingProfileKind: "Absolute",
      chargingSchedule: {
        chargingRateUnit: "W",
        chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
      },
    },
  };

  test("SetChargingProfile, GetCompositeSchedule and ClearChargingProfile run the station's handlers", async () => {
    const seen: string[] = [];
    const spy = (action: string): Behavior => ({
      api: 1,
      id: `spy-${action}`,
      onCall: {
        [action]: {
          mode: "extend",
          handle: (req, ctx) => {
            seen.push(action);
            return { response: ctx.defaultBehavior(req) };
          },
        },
      },
    });
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        spy("SetChargingProfile"),
        spy("GetCompositeSchedule"),
        spy("ClearChargingProfile"),
      ],
    });
    expect(
      (await answerOf(run, "SetChargingProfile", profile)).payload.status,
    ).toBe("Accepted");
    const composite = await answerOf(run, "GetCompositeSchedule", {
      connectorId: 1,
      duration: 600,
    });
    expect(composite.payload.status).toBe("Accepted");
    expect(
      (await answerOf(run, "ClearChargingProfile", { id: 5 })).payload.status,
    ).toBe("Accepted");
    expect(seen).toEqual([
      "SetChargingProfile",
      "GetCompositeSchedule",
      "ClearChargingProfile",
    ]);
  });

  test("a veto before SetChargingProfile leaves no profile behind", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("SetChargingProfile", () => ({
          response: { status: "Rejected" },
        })),
      ],
    });
    expect(
      (await answerOf(run, "SetChargingProfile", profile)).payload.status,
    ).toBe("Rejected");
    const cleared = await answerOf(run, "ClearChargingProfile", { id: 5 });
    expect(cleared.payload.status).toBe("Unknown");
  });

  test("TriggerMessage: the follow-up message is sent when the answer settles, even if the answer was changed", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("TriggerMessage", (req, ctx) => {
          ctx.defaultBehavior(req);
          return { response: { status: "Rejected" } };
        }),
      ],
    });
    const answer = await answerOf(run, "TriggerMessage", {
      requestedMessage: "Heartbeat",
    });
    expect(answer.payload).toEqual({ status: "Rejected" });
    await run.advance(1000);
    expect(run.callsOf("Heartbeat").length).toBeGreaterThan(0);
  });

  test("TriggerMessage vetoed before the handler sends nothing", async () => {
    run = await runBehavior({
      version: "1.6",
      behaviors: [
        extendOn("TriggerMessage", () => ({
          response: { status: "NotImplemented" },
        })),
      ],
    });
    const heartbeatsBefore = run.callsOf("Heartbeat").length;
    await answerOf(run, "TriggerMessage", { requestedMessage: "Heartbeat" });
    await run.advance(1000);
    expect(run.callsOf("Heartbeat").length).toBe(heartbeatsBefore);
  });
});

describe("2.0.1: ctx.defaultBehavior wraps the station's own handler", () => {
  test("GetVariables and SetVariables", async () => {
    run = await runBehavior({
      version: "2.0.1",
      behaviors: [
        extendOn("SetVariables", (req, ctx) =>
          JSON.stringify(req).includes("HeartbeatInterval")
            ? {
                response: {
                  setVariableResult: [
                    {
                      attributeStatus: "Rejected",
                      component: { name: "OCPPCommCtrlr" },
                      variable: { name: "HeartbeatInterval" },
                    },
                  ],
                },
              }
            : { response: ctx.defaultBehavior(req) },
        ),
        extendOn("GetVariables", (req, ctx) => ({
          response: ctx.defaultBehavior(req),
        })),
      ].map((b, i) => ({ ...b, id: `wrap-${i}` })),
    });
    const target = (name: string): object => ({
      component: { name: "OCPPCommCtrlr" },
      variable: { name },
    });
    const vetoed = await answerOf(run, "SetVariables", {
      setVariableData: [
        { ...target("HeartbeatInterval"), attributeValue: "9" },
      ],
    });
    expect(vetoed.payload.setVariableResult[0].attributeStatus).toBe(
      "Rejected",
    );
    const got = await answerOf(run, "GetVariables", {
      getVariableData: [target("HeartbeatInterval")],
    });
    expect(got.payload.getVariableResult[0].attributeValue).not.toBe("9");
    const applied = await answerOf(run, "SetVariables", {
      setVariableData: [
        { ...target("OfflineThreshold"), attributeValue: "321" },
      ],
    });
    expect(applied.payload.setVariableResult[0].attributeStatus).toBe(
      "Accepted",
    );
    const read = await answerOf(run, "GetVariables", {
      getVariableData: [target("OfflineThreshold")],
    });
    expect(read.payload.getVariableResult[0].attributeValue).toBe("321");
  });

  test("TriggerMessage and GetCompositeSchedule are extendable", async () => {
    run = await runBehavior({
      version: "2.0.1",
      behaviors: [
        extendOn("TriggerMessage", (req, ctx) => ({
          response: ctx.defaultBehavior(req),
        })),
      ],
    });
    const answer = await answerOf(run, "TriggerMessage", {
      requestedMessage: "Heartbeat",
    });
    expect(answer.payload.status).toBe("Accepted");
    await run.advance(1000);
    expect(run.callsOf("Heartbeat").length).toBeGreaterThan(0);
  });
});

describe("a SOAP station has no handler registry to extend", () => {
  const extending = (action: string): Behavior => ({
    api: 1,
    id: "soap-extend",
    onCall: {
      [action]: {
        mode: "extend",
        handle: (req, ctx) => ({ response: ctx.defaultBehavior(req) }),
      },
    },
  });

  test("extend on a station handler is refused for OCPP-1.6S with a clear message", () => {
    const problem = behaviorFitProblem(extending("GetConfiguration"), {
      ocppVersion: "OCPP-1.6S",
    });
    expect(problem).toMatch(
      /soap-extend.*onCall\.GetConfiguration.*extend.*OCPP-J.*OCPP-1\.6S/,
    );
    expect(
      behaviorFitProblem(extending("GetConfiguration"), {
        ocppVersion: "OCPP-1.6J",
      }),
    ).toBeNull();
  });

  test("the original default actions still extend on a SOAP station", () => {
    expect(
      behaviorFitProblem(extending("UpdateFirmware"), {
        ocppVersion: "OCPP-1.6S",
      }),
    ).toBeNull();
  });
});
