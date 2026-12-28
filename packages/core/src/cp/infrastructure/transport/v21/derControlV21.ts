import type {
  ClearDERControlRequest as ClearDERControlRequestV21,
  ClearDERControlResponse as ClearDERControlResponseV21,
  GetDERControlRequest as GetDERControlRequestV21,
  GetDERControlResponse as GetDERControlResponseV21,
  ReportDERControlRequest as ReportDERControlRequestV21,
  SetDERControlResponse as SetDERControlResponseV21,
} from "@open-ocpp-stack/ocpp-ts/model/v21";
import type {
  DerControlField,
  DerControlStore,
  StoredDerControl,
} from "../../../domain/der/DerControlStore";
import type {
  V201HandlerResult,
  V201InboundContext,
  V201InboundHandler,
} from "../v201/inboundRegistryV201";
import { isNonEmpty } from "@open-ocpp-stack/ocpp-ts/model";
import { stationNow } from "../stationNow";

/** Schema maxItems of every per-type array in ReportDERControlRequest. */
const MAX_PER_TYPE = 24;

const NOT_SUPPORTED = { status: "NotSupported" } as const;

type Handle = V201InboundHandler["handle"];

/** One report entry: the stored control wrapped as its *GetType. */
function reportEntry(c: StoredDerControl): Record<string, unknown> {
  const base = { id: c.controlId };
  const flags = { isDefault: c.isDefault, isSuperseded: c.isSuperseded };
  switch (c.field) {
    case "curve":
      return { ...base, curveType: c.controlType, ...flags, curve: c.payload };
    case "fixedPFAbsorb":
    case "fixedPFInject":
      return { ...base, ...flags, fixedPF: c.payload };
    case "fixedVar":
      return { ...base, ...flags, fixedVar: c.payload };
    case "freqDroop":
      return { ...base, ...flags, freqDroop: c.payload };
    case "limitMaxDischarge":
      return { ...base, ...flags, limitMaxDischarge: c.payload };
    case "enterService":
      // The generated EnterServiceGetType has no isDefault/isSuperseded.
      return { ...base, enterService: c.payload };
    case "gradient":
      return { ...base, gradient: c.payload };
  }
}

/**
 * The ReportDERControlRequest payloads that report `controls` for `requestId`:
 * per-type arrays of at most 24 entries each (schema maxItems), `tbc: true` on
 * all but the last (R04.FR.31, R04.FR.32).
 */
export function buildDerReports(
  requestId: number,
  controls: readonly StoredDerControl[],
): ReportDERControlRequestV21[] {
  const byField = new Map<DerControlField, Record<string, unknown>[]>();
  for (const c of controls) {
    const list = byField.get(c.field) ?? [];
    list.push(reportEntry(c));
    byField.set(c.field, list);
  }
  let messages = 0;
  for (const list of byField.values()) {
    messages = Math.max(messages, Math.ceil(list.length / MAX_PER_TYPE));
  }
  const reports: ReportDERControlRequestV21[] = [];
  for (let i = 0; i < messages; i++) {
    const report: Record<string, unknown> = { requestId };
    for (const [field, list] of byField) {
      const chunk = list.slice(i * MAX_PER_TYPE, (i + 1) * MAX_PER_TYPE);
      if (chunk.length > 0) report[field] = chunk;
    }
    if (i < messages - 1) report.tbc = true; // R04.FR.32
    reports.push(report as unknown as ReportDERControlRequestV21);
  }
  return reports;
}

/**
 * Handlers for SetDERControl, GetDERControl and ClearDERControl. `storeOf`
 * returns null for a station without DER control: the answer is then
 * NotSupported.
 */
export function buildDerControlHandlersV21(
  storeOf: (ctx: V201InboundContext) => DerControlStore | null,
): Record<"SetDERControl" | "GetDERControl" | "ClearDERControl", Handle> {
  const setDer: Handle = (payload, ctx): V201HandlerResult => {
    const store = storeOf(ctx);
    if (!store) {
      return { response: NOT_SUPPORTED satisfies SetDERControlResponseV21 };
    }
    const result = store.set(
      payload as Parameters<typeof store.set>[0],
      stationNow(ctx.chargePoint).getTime(),
    );
    const superseded = result.supersededIds ?? [];
    const response: SetDERControlResponseV21 = {
      status: result.status,
      ...(isNonEmpty(superseded) && { supersededIds: superseded }),
    };
    return { response };
  };

  const getDer: Handle = (payload, ctx): V201HandlerResult => {
    const store = storeOf(ctx);
    if (!store) {
      return { response: NOT_SUPPORTED satisfies GetDERControlResponseV21 };
    }
    const req = payload as GetDERControlRequestV21;
    const { status, controls } = store.get(
      {
        isDefault: req.isDefault,
        controlType: req.controlType,
        controlId: req.controlId,
      },
      stationNow(ctx.chargePoint).getTime(),
    );
    const response: GetDERControlResponseV21 = { status };
    if (status !== "Accepted") return { response };
    const reports = buildDerReports(req.requestId, controls);
    return {
      response,
      afterResult: () => {
        for (const report of reports) {
          // ReportDERControl is a 2.1-only action, absent from the shared
          // V201Action union.
          ctx.sendCall("ReportDERControl" as never, report as never);
        }
      },
    };
  };

  const clearDer: Handle = (payload, ctx): V201HandlerResult => {
    const store = storeOf(ctx);
    if (!store) {
      return { response: NOT_SUPPORTED satisfies ClearDERControlResponseV21 };
    }
    const req = payload as ClearDERControlRequestV21;
    const { status } = store.clear(
      {
        isDefault: req.isDefault,
        controlType: req.controlType,
        controlId: req.controlId,
      },
      stationNow(ctx.chargePoint).getTime(),
    );
    return { response: { status } satisfies ClearDERControlResponseV21 };
  };

  return {
    SetDERControl: setDer,
    GetDERControl: getDer,
    ClearDERControl: clearDer,
  };
}
