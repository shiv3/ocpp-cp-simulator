import { afterEach, describe, expect, it } from "bun:test";

import { OCPPStatus } from "../../cp/domain/types/OcppTypes";
import { externalLimitsOf } from "../../cp/domain/charge-point/ExternalLimitStore";
import { drainMicrotasks, VirtualClock } from "../../cp/shared/clock";
import type { WireFrame, WireVersion } from "./FakeCsms";
import { Rig } from "./rig";
import { payloadGuard } from "../../cp/shared/ocppPayloads";

const isValidClearedChargingLimitRequestV201 = payloadGuard(
  "2.0.1",
  "ClearedChargingLimit",
  "request",
);
const isValidNotifyChargingLimitRequestV201 = payloadGuard(
  "2.0.1",
  "NotifyChargingLimit",
  "request",
);
const isValidReportChargingProfilesRequestV201 = payloadGuard(
  "2.0.1",
  "ReportChargingProfiles",
  "request",
);
const isValidTransactionEventRequestV201 = payloadGuard(
  "2.0.1",
  "TransactionEvent",
  "request",
);
const isValidClearedChargingLimitRequestV21 = payloadGuard(
  "2.1",
  "ClearedChargingLimit",
  "request",
);
const isValidNotifyChargingLimitRequestV21 = payloadGuard(
  "2.1",
  "NotifyChargingLimit",
  "request",
);
const isValidReportChargingProfilesRequestV21 = payloadGuard(
  "2.1",
  "ReportChargingProfiles",
  "request",
);

/**
 * #931 (UC-05): the OCPP 2.x reporting of external limits (2.0.1 Part 2 K11,
 * K12, K13) against the fake CSMS, on a VirtualClock with the station wired
 * in memory. The limit is set through the station's external limit store,
 * the entry point of `electrical.limit.*`.
 */
const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function rigOf(version: WireVersion = "2.0.1", capable = true) {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version,
    memory: true,
    simulation: { clock, seed: "extlimit" },
    // The station reports external limits (chargerCapabilities.externalLimits).
    transportOptions: capable
      ? { chargerCapabilities: { connectors: [], externalLimits: {} } }
      : {},
  });
  rigs.push(rig);
  const settle = async () => {
    await rig.csms.settle();
    await drainMicrotasks();
    await rig.csms.settle();
  };
  const advance = async (ms: number) => {
    await clock.advanceBy(ms);
    await settle();
  };
  return { rig, clock, settle, advance };
}

async function setVariable(
  rig: Rig,
  variable: string,
  value: string,
): Promise<void> {
  const answer = await rig.csms.call("SetVariables", {
    setVariableData: [
      {
        component: { name: "SmartChargingCtrlr" },
        variable: { name: variable },
        attributeValue: value,
      },
    ],
  });
  const result = (
    answer.payload as { setVariableResult: { attributeStatus: string }[] }
  ).setVariableResult[0];
  expect(result?.attributeStatus).toBe("Accepted");
}

function sentSince(rig: Rig, from: number, action?: string): WireFrame[] {
  return rig.csms.frames
    .slice(from)
    .filter(
      (f) =>
        f.dir === "CP>" &&
        f.kind === "call" &&
        (action === undefined || f.action === action),
    );
}

const SPEC_ACTIONS = new Set([
  "NotifyChargingLimit",
  "ClearedChargingLimit",
  "TransactionEvent",
  "ReportChargingProfiles",
]);

describe("external limits on the OCPP 2.0.1 wire (K11-K13)", () => {
  it("without chargerCapabilities.externalLimits the switches do not exist", async () => {
    const { rig } = await rigOf("2.0.1", false);
    const answer = await rig.csms.call("GetVariables", {
      getVariableData: [
        "ExternalControlSignalsEnabled",
        "NotifyChargingLimitWithSchedules",
        "LimitChangeSignificance",
      ].map((variable) => ({
        component: { name: "SmartChargingCtrlr" },
        variable: { name: variable },
      })),
    });
    const results = (
      answer.payload as { getVariableResult: { attributeStatus: string }[] }
    ).getVariableResult;
    expect(results.map((r) => r.attributeStatus)).toEqual([
      "UnknownVariable",
      "UnknownVariable",
      "UnknownVariable",
    ]);
  });

  it("sends nothing while ExternalControlSignalsEnabled is false (the default)", async () => {
    const { rig, settle } = await rigOf();
    const from = rig.csms.mark();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "site-ems",
      maxPowerW: 6000,
    });
    await settle();
    externalLimitsOf(rig.cp).clear(1);
    await settle();
    expect(
      sentSince(rig, from).filter((f) => SPEC_ACTIONS.has(f.action ?? "")),
    ).toEqual([]);
    const answer = await rig.csms.call("GetChargingProfiles", {
      requestId: 7,
      chargingProfile: {
        chargingProfilePurpose: "ChargingStationExternalConstraints",
      },
    });
    expect((answer.payload as { status: string }).status).toBe("NoProfiles");
  });

  it("K12.FR.02/04, K13.FR.02: Notify on set and significant change, Cleared on clear", async () => {
    const { rig, settle } = await rigOf();
    await setVariable(rig, "ExternalControlSignalsEnabled", "true");
    await setVariable(rig, "LimitChangeSignificance", "5.5");
    const store = externalLimitsOf(rig.cp);

    let from = rig.csms.mark();
    store.set({ connectorId: 1, source: "site-ems", maxPowerW: 6000 });
    await settle();
    const notified = sentSince(rig, from, "NotifyChargingLimit");
    expect(notified).toHaveLength(1);
    expect(notified[0]!.payload).toEqual({
      chargingLimit: { chargingLimitSource: "EMS" },
      evseId: 1,
    });
    expect(isValidNotifyChargingLimitRequestV201(notified[0]!.payload)).toBe(
      true,
    );

    // A renewal and a 5 % step (not more than 5.5 %) stay quiet; the
    // baseline stays 6000, so the next step (10 % below it) is reported.
    from = rig.csms.mark();
    store.renew(1, "site-ems", { ttlMs: 120_000 });
    store.set({ connectorId: 1, source: "site-ems", maxPowerW: 5700 });
    await settle();
    expect(sentSince(rig, from, "NotifyChargingLimit")).toHaveLength(0);
    store.set({ connectorId: 1, source: "site-ems", maxPowerW: 5400 });
    await settle();
    expect(sentSince(rig, from, "NotifyChargingLimit")).toHaveLength(1);

    from = rig.csms.mark();
    store.clear(1);
    await settle();
    const cleared = sentSince(rig, from);
    expect(cleared.map((f) => f.action)).toEqual(["ClearedChargingLimit"]);
    expect(cleared[0]!.payload).toEqual({
      chargingLimitSource: "EMS",
      evseId: 1,
    });
    expect(isValidClearedChargingLimitRequestV201(cleared[0]!.payload)).toBe(
      true,
    );
  });

  it("K12.FR.03: the schedule with NotifyChargingLimitWithSchedules; expiry clears (K13.FR.02)", async () => {
    const { rig, clock, settle, advance } = await rigOf();
    await setVariable(rig, "ExternalControlSignalsEnabled", "true");
    await setVariable(rig, "NotifyChargingLimitWithSchedules", "true");
    const from = rig.csms.mark();
    const now = clock.now();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "dso",
      maxCurrentA: 10,
      limitSource: "SO",
      gridCritical: true,
      ttlMs: 60_000,
    });
    await settle();
    const [notify] = sentSince(rig, from, "NotifyChargingLimit");
    expect(notify!.payload).toEqual({
      chargingLimit: { chargingLimitSource: "SO", isGridCritical: true },
      evseId: 1,
      chargingSchedule: [
        {
          id: -5,
          startSchedule: new Date(now).toISOString(),
          duration: 60,
          chargingRateUnit: "A",
          chargingSchedulePeriod: [{ startPeriod: 0, limit: 10 }],
        },
      ],
    });
    expect(isValidNotifyChargingLimitRequestV201(notify!.payload)).toBe(true);

    await advance(60_000);
    const cleared = sentSince(rig, from, "ClearedChargingLimit");
    expect(cleared.map((f) => f.payload)).toEqual([
      { chargingLimitSource: "SO", evseId: 1 },
    ]);
  });

  it("K11.FR.02/04, K13.FR.03: during a transaction the rate change follows as ChargingRateChanged", async () => {
    const { rig, settle } = await rigOf();
    await setVariable(rig, "ExternalControlSignalsEnabled", "true");
    const connector = rig.cp.getConnector(1)!;
    connector.evSettings = {
      ...connector.evSettings,
      maxChargingPowerKw: 22,
      currentType: "AC",
      voltageV: 230,
      phases: 3,
      powerFactor: 1,
    };
    rig.plugIn();
    await settle();
    await rig.cp.startTransaction("TAG-1", 1);
    await settle();
    rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
    await settle();

    let from = rig.csms.mark();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "site-ems",
      maxPowerW: 6000,
    });
    await settle();
    let sent = sentSince(rig, from).filter((f) =>
      SPEC_ACTIONS.has(f.action ?? ""),
    );
    expect(sent.map((f) => f.action)).toEqual([
      "NotifyChargingLimit",
      "TransactionEvent",
    ]);
    const updated = sent[1]!.payload as Record<string, unknown>;
    expect(updated.eventType).toBe("Updated");
    expect(updated.triggerReason).toBe("ChargingRateChanged");
    expect(isValidTransactionEventRequestV201(updated)).toBe(true);
    expect(connector.operatingPoint().boundW).toBe(6000);

    // The same cap from a second EMS source: the group's limit is unchanged
    // and so is the rate: nothing to report.
    from = rig.csms.mark();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "hems",
      maxPowerW: 6000,
    });
    await settle();
    expect(
      sentSince(rig, from).filter((f) => SPEC_ACTIONS.has(f.action ?? "")),
    ).toEqual([]);

    from = rig.csms.mark();
    externalLimitsOf(rig.cp).clear(1);
    await settle();
    sent = sentSince(rig, from).filter((f) => SPEC_ACTIONS.has(f.action ?? ""));
    expect(sent.map((f) => f.action)).toEqual([
      "ClearedChargingLimit",
      "TransactionEvent",
    ]);
    expect((sent[1]!.payload as { triggerReason: string }).triggerReason).toBe(
      "ChargingRateChanged",
    );
  });

  it("K12.FR.05: GetChargingProfiles reports a ChargingStationExternalConstraints profile with its source", async () => {
    const { rig, settle } = await rigOf();
    await setVariable(rig, "ExternalControlSignalsEnabled", "true");
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "site-ems",
      maxPowerW: 6000,
      ttlMs: 600_000,
    });
    await settle();

    const none = await rig.csms.call("GetChargingProfiles", {
      requestId: 1,
      chargingProfile: { chargingLimitSource: ["CSO"] },
    });
    expect((none.payload as { status: string }).status).toBe("NoProfiles");

    const from = rig.csms.mark();
    const answer = await rig.csms.call("GetChargingProfiles", {
      requestId: 2,
      evseId: 1,
      chargingProfile: { chargingLimitSource: ["EMS", "SO"] },
    });
    expect((answer.payload as { status: string }).status).toBe("Accepted");
    await settle();
    const reports = sentSince(rig, from, "ReportChargingProfiles");
    expect(reports).toHaveLength(1);
    const report = reports[0]!.payload as {
      chargingLimitSource: string;
      tbc?: boolean;
      evseId: number;
      chargingProfile: {
        id: number;
        chargingProfilePurpose: string;
        stackLevel: number;
      }[];
    };
    expect(isValidReportChargingProfilesRequestV201(report)).toBe(true);
    expect(report.chargingLimitSource).toBe("EMS");
    expect(report.tbc).toBeUndefined();
    expect(report.evseId).toBe(1);
    expect(report.chargingProfile).toHaveLength(1);
    expect(report.chargingProfile[0]).toMatchObject({
      id: -4,
      stackLevel: 0,
      chargingProfilePurpose: "ChargingStationExternalConstraints",
      chargingProfileKind: "Absolute",
    });
  });

  it("OCPP 2.1: the same messages, valid against the 2.1 schemas", async () => {
    const { rig, settle } = await rigOf("2.1");
    await setVariable(rig, "ExternalControlSignalsEnabled", "true");
    await setVariable(rig, "NotifyChargingLimitWithSchedules", "true");
    const from = rig.csms.mark();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "site-ems",
      maxPowerW: 6000,
      maxCurrentA: 16,
    });
    await settle();
    await rig.csms.call("GetChargingProfiles", {
      requestId: 3,
      chargingProfile: {
        chargingProfilePurpose: "ChargingStationExternalConstraints",
      },
    });
    await settle();
    externalLimitsOf(rig.cp).clear(1);
    await settle();
    const [notify] = sentSince(rig, from, "NotifyChargingLimit");
    const [report] = sentSince(rig, from, "ReportChargingProfiles");
    const [cleared] = sentSince(rig, from, "ClearedChargingLimit");
    expect(isValidNotifyChargingLimitRequestV21(notify?.payload)).toBe(true);
    expect(
      (notify!.payload as { chargingSchedule: unknown[] }).chargingSchedule,
    ).toHaveLength(2);
    expect(isValidReportChargingProfilesRequestV21(report?.payload)).toBe(true);
    expect(isValidClearedChargingLimitRequestV21(cleared?.payload)).toBe(true);
  });

  it("OCPP 1.6 has no equivalent: a limit sends nothing", async () => {
    const { rig, settle } = await rigOf("1.6");
    const from = rig.csms.mark();
    externalLimitsOf(rig.cp).set({
      connectorId: 1,
      source: "site-ems",
      maxPowerW: 6000,
    });
    await settle();
    externalLimitsOf(rig.cp).clear(1);
    await settle();
    expect(sentSince(rig, from)).toEqual([]);
  });
});
