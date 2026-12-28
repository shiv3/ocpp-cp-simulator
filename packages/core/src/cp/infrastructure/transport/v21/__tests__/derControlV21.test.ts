import { describe, expect, it, vi } from "vitest";
import {
  DER_CONTROL_TYPES,
  DerControlStore,
} from "../../../../domain/der/DerControlStore";
import type { V201InboundContext } from "../../v201/inboundRegistryV201";
import { buildDerControlHandlersV21, buildDerReports } from "../derControlV21";
import { payloadGuard } from "../../../../shared/ocppPayloads";

const isValidReportDERControlRequestV21 = payloadGuard(
  "2.1",
  "ReportDERControl",
  "request",
);

const NOW = Date.UTC(2026, 11, 24, 10, 0, 0);
const START = new Date(NOW + 60_000).toISOString();

function makeCtx(): {
  ctx: V201InboundContext;
  sendCall: ReturnType<typeof vi.fn>;
} {
  const sendCall = vi.fn();
  const ctx = {
    chargePoint: { nowDate: () => new Date(NOW) },
    logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    sendCall,
  } as unknown as V201InboundContext;
  return { ctx, sendCall };
}

function setup() {
  const store = new DerControlStore(DER_CONTROL_TYPES);
  const handlers = buildDerControlHandlersV21(() => store);
  return { store, handlers, ...makeCtx() };
}

const curveReq = (id: string, priority = 1) => ({
  isDefault: false,
  controlId: id,
  controlType: "VoltWatt",
  curve: {
    priority,
    yUnit: "PctMaxW",
    curveData: [
      { x: 100, y: 100 },
      { x: 110, y: 0 },
    ],
    startTime: START,
    duration: 600,
  },
});
const pfReq = {
  isDefault: true,
  controlId: "pf",
  controlType: "FixedPFAbsorb",
  fixedPFAbsorb: { priority: 2, displacement: 0.9, excitation: true },
};
const maxDischargeReq = {
  isDefault: true,
  controlId: "md",
  controlType: "LimitMaxDischarge",
  limitMaxDischarge: { priority: 3, pctMaxDischargePower: 50 },
};

async function run(
  handle: (p: unknown, c: V201InboundContext) => unknown,
  payload: unknown,
  ctx: V201InboundContext,
) {
  return (await handle(payload, ctx)) as {
    response: Record<string, unknown>;
    afterResult?: () => void;
  };
}

describe("DER control handlers without a store", () => {
  it("answers NotSupported to all three", async () => {
    const handlers = buildDerControlHandlersV21(() => null);
    const { ctx } = makeCtx();
    for (const [action, payload] of [
      ["SetDERControl", curveReq("a")],
      ["GetDERControl", { requestId: 1 }],
      ["ClearDERControl", { isDefault: true }],
    ] as const) {
      const r = await run(handlers[action], payload, ctx);
      expect(r.response).toEqual({ status: "NotSupported" });
      expect(r.afterResult).toBeUndefined();
    }
  });
});

describe("SetDERControl", () => {
  it("stores the control and answers Accepted", async () => {
    const { store, handlers, ctx } = setup();
    const r = await run(handlers.SetDERControl, curveReq("a"), ctx);
    expect(r.response).toEqual({ status: "Accepted" });
    expect(store.all().map((c) => c.controlId)).toEqual(["a"]);
  });

  it("returns supersededIds only when there are some (R04.FR.06)", async () => {
    const { handlers, ctx } = setup();
    await run(handlers.SetDERControl, curveReq("a", 5), ctx);
    const r = await run(handlers.SetDERControl, curveReq("b", 1), ctx);
    expect(r.response).toEqual({ status: "Accepted", supersededIds: ["a"] });
  });

  it("answers Rejected for a mismatching control field (R04.FR.17)", async () => {
    const { handlers, ctx } = setup();
    const bad = { ...curveReq("a"), controlType: "FixedVar" };
    expect((await run(handlers.SetDERControl, bad, ctx)).response).toEqual({
      status: "Rejected",
    });
  });
});

describe("GetDERControl", () => {
  it("sends one report after the result with the right entry shapes", async () => {
    const { handlers, ctx, sendCall } = setup();
    for (const req of [curveReq("c1"), pfReq, maxDischargeReq]) {
      await run(handlers.SetDERControl, req, ctx);
    }
    const r = await run(handlers.GetDERControl, { requestId: 7 }, ctx);
    expect(r.response).toEqual({ status: "Accepted" });
    expect(sendCall).not.toHaveBeenCalled();
    r.afterResult?.();
    expect(sendCall).toHaveBeenCalledTimes(1);
    const [action, payload] = sendCall.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(action).toBe("ReportDERControl");
    expect(payload.requestId).toBe(7);
    expect(payload.tbc).toBeUndefined();
    expect(payload.curve).toEqual([
      {
        id: "c1",
        curveType: "VoltWatt",
        isDefault: false,
        isSuperseded: false,
        curve: curveReq("c1").curve,
      },
    ]);
    expect(payload.fixedPFAbsorb).toEqual([
      {
        id: "pf",
        isDefault: true,
        isSuperseded: false,
        fixedPF: pfReq.fixedPFAbsorb,
      },
    ]);
    expect(payload.limitMaxDischarge).toEqual([
      {
        id: "md",
        isDefault: true,
        isSuperseded: false,
        limitMaxDischarge: maxDischargeReq.limitMaxDischarge,
      },
    ]);
    expect(isValidReportDERControlRequestV21(payload)).toBe(true);
  });

  it("splits more than 24 entries of a type over reports with tbc (R04.FR.32)", async () => {
    const { handlers, ctx, sendCall } = setup();
    for (let i = 0; i < 30; i++) {
      // Distinct priorities would supersede each other; superseded controls
      // are reported as well, so the count is the same.
      await run(handlers.SetDERControl, curveReq(`c${i}`, 5), ctx);
    }
    const r = await run(handlers.GetDERControl, { requestId: 3 }, ctx);
    r.afterResult?.();
    expect(sendCall).toHaveBeenCalledTimes(2);
    const first = sendCall.mock.calls[0]?.[1] as Record<string, unknown[]>;
    const second = sendCall.mock.calls[1]?.[1] as Record<string, unknown[]>;
    expect(first.curve).toHaveLength(24);
    expect(first.tbc).toBe(true);
    expect(second.curve).toHaveLength(6);
    expect(second.tbc).toBeUndefined();
    expect(first.requestId).toBe(3);
    expect(second.requestId).toBe(3);
    expect(isValidReportDERControlRequestV21(first)).toBe(true);
    expect(isValidReportDERControlRequestV21(second)).toBe(true);
  });

  it("answers NotFound and sends nothing when nothing matches (R04.FR.30)", async () => {
    const { handlers, ctx, sendCall } = setup();
    const r = await run(handlers.GetDERControl, { requestId: 1 }, ctx);
    expect(r.response).toEqual({ status: "NotFound" });
    expect(r.afterResult).toBeUndefined();
    expect(sendCall).not.toHaveBeenCalled();
  });

  it("answers NotSupported for an unsupported controlType (R04.FR.36)", async () => {
    const store = new DerControlStore(["VoltWatt"]);
    const handlers = buildDerControlHandlersV21(() => store);
    const { ctx } = makeCtx();
    const r = await run(
      handlers.GetDERControl,
      { requestId: 1, controlType: "VoltVar" },
      ctx,
    );
    expect(r.response).toEqual({ status: "NotSupported" });
  });
});

describe("buildDerReports", () => {
  it("returns no report for no controls", () => {
    expect(buildDerReports(1, [])).toEqual([]);
  });
});

describe("ClearDERControl", () => {
  it("clears by id (R04.FR.46) and answers NotFound afterwards (R04.FR.42)", async () => {
    const { store, handlers, ctx } = setup();
    await run(handlers.SetDERControl, curveReq("a"), ctx);
    const ok = await run(
      handlers.ClearDERControl,
      { isDefault: false, controlId: "a" },
      ctx,
    );
    expect(ok.response).toEqual({ status: "Accepted" });
    expect(store.all()).toHaveLength(0);
    const again = await run(
      handlers.ClearDERControl,
      { isDefault: false, controlId: "a" },
      ctx,
    );
    expect(again.response).toEqual({ status: "NotFound" });
  });
});
