import { describe, expect, it } from "vitest";
import { convertTraceToScenario } from "../index";
import type { InvariantRecord } from "../types";

let n = 0;
const at = (s: number) =>
  new Date(Date.UTC(2026, 0, 1, 10, 0, s)).toISOString();
const call = (
  s: number,
  action: string,
  payload: unknown,
  extra: Partial<InvariantRecord> = {},
): InvariantRecord[] => {
  const id = `m${++n}`;
  return [
    {
      ocppVersion: "1.6",
      chargePointId: "CP1",
      timestamp: at(s),
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: id,
      action,
      payload,
      ...extra,
    },
    {
      ocppVersion: "1.6",
      chargePointId: "CP1",
      timestamp: at(s),
      direction: "csms-to-cp",
      messageType: "CALLRESULT",
      messageId: id,
      action,
      payload:
        action === "StartTransaction"
          ? { transactionId: 7, idTagInfo: { status: "Accepted" } }
          : {},
      ...extra,
    },
  ];
};
const sv = (wh: string, extra = {}) => ({
  value: wh,
  measurand: "Energy.Active.Import.Register",
  unit: "Wh",
  ...extra,
});

const v16: InvariantRecord[] = [
  ...call(0, "BootNotification", {
    chargePointVendor: "Acme",
    chargePointModel: "X1",
    firmwareVersion: "1.2.3",
  }),
  ...call(1, "StatusNotification", {
    connectorId: 1,
    status: "Available",
    errorCode: "NoError",
  }),
  ...call(10, "StatusNotification", {
    connectorId: 1,
    status: "Preparing",
    errorCode: "NoError",
  }),
  ...call(12, "Authorize", { idTag: "TAG1" }),
  ...call(13, "StartTransaction", {
    connectorId: 1,
    idTag: "TAG1",
    meterStart: 100,
    timestamp: at(13),
  }),
  ...call(14, "StatusNotification", {
    connectorId: 1,
    status: "Charging",
    errorCode: "NoError",
  }),
  ...call(43, "MeterValues", {
    connectorId: 1,
    transactionId: 7,
    meterValue: [
      {
        timestamp: at(43),
        sampledValue: [
          sv("600"),
          { value: "7000", measurand: "Power.Active.Import", unit: "W" },
        ],
      },
    ],
  }),
  ...call(73, "MeterValues", {
    connectorId: 1,
    transactionId: 7,
    meterValue: [
      { timestamp: at(73), sampledValue: [sv("1.2", { unit: "kWh" })] },
    ],
  }),
  ...call(80, "StopTransaction", {
    transactionId: 7,
    meterStop: 1300,
    reason: "EVDisconnected",
    timestamp: at(80),
  }),
  ...call(81, "StatusNotification", {
    connectorId: 1,
    status: "Finishing",
    errorCode: "NoError",
  }),
  ...call(85, "StatusNotification", {
    connectorId: 1,
    status: "Available",
    errorCode: "NoError",
  }),
  ...call(90, "Heartbeat", {}),
];

const types = (r: ReturnType<typeof convertTraceToScenario>) => {
  if (!r.ok) throw new Error(r.message);
  return r.scenario.nodes.map(
    (nd) => `${nd.type}${nd.data.action ? `:${nd.data.action}` : ""}`,
  );
};

describe("convertTraceToScenario, 1.6", () => {
  const r = convertTraceToScenario(v16);
  it("turns the session into the visible steps, with the recorded gaps", () => {
    if (!r.ok) throw new Error(r.message);
    expect(types(r)).toEqual([
      "start",
      "connectorPlug:plugin",
      "delay",
      "meterValue", // the register at the recorded meterStart
      "transaction:start",
      "delay",
      "meterValue",
      "delay",
      "meterValue",
      "delay",
      "meterValue",
      "transaction:stop",
      "delay",
      "connectorPlug:plugout",
      "end",
    ]);
    const nodes = r.scenario.nodes;
    expect(
      nodes.filter((x) => x.type === "delay").map((x) => x.data.delaySeconds),
    ).toEqual([3, 30, 30, 7, 5]);
    expect(
      nodes
        .filter((x) => x.type === "meterValue")
        .map((x) => [x.data.value, x.data.sendMessage]),
    ).toEqual([
      [100, false],
      [600, true],
      [1200, true],
      [1300, false],
    ]);
    expect(nodes.find((x) => x.data.action === "start")?.data.tagId).toBe(
      "TAG1",
    );
    expect(nodes.find((x) => x.data.action === "stop")?.data.stopReason).toBe(
      "EVDisconnected",
    );
    expect(r.scenario.targetId).toBe(1);
    expect(r.scenario.edges).toHaveLength(r.scenario.nodes.length - 1);
  });
  it("lists what it could not express, and the identity flags", () => {
    if (!r.ok) throw new Error(r.message);
    const text = r.report.notExpressed.join("\n");
    expect(text).toContain("firmware 1.2.3");
    expect(text).toContain("1 x Power.Active.Import");
    expect(text).toContain("1 x Heartbeat");
    expect(text).toContain("Finishing on connector 1");
    expect(r.scenario.description).toContain('--vendor "Acme" --model "X1"');
    expect(r.scenario.description).toContain("Not expressed:");
    expect(r.report.identity).toMatchObject({ vendor: "Acme", model: "X1" });
  });
  it("caps a gap with maxGapSeconds", () => {
    const c = convertTraceToScenario(v16, { maxGapSeconds: 5 });
    if (!c.ok) throw new Error(c.message);
    expect(
      c.scenario.nodes
        .filter((x) => x.type === "delay")
        .map((x) => x.data.delaySeconds),
    ).toEqual([3, 5, 5, 5, 5]);
  });
  it("keeps an Authorize that no start follows as a presentToken step", () => {
    const rec = [...call(0, "Authorize", { idTag: "OTHER" }), ...v16];
    const c = convertTraceToScenario(rec);
    expect(types(c)).toContain("presentToken");
  });
  it("sets the writable configuration keys the station reported", () => {
    const id = "gc1";
    const rec: InvariantRecord[] = [
      ...v16,
      {
        ocppVersion: "1.6",
        chargePointId: "CP1",
        direction: "csms-to-cp",
        messageType: "CALL",
        messageId: id,
        action: "GetConfiguration",
        payload: {},
      },
      {
        ocppVersion: "1.6",
        chargePointId: "CP1",
        direction: "cp-to-csms",
        messageType: "CALLRESULT",
        messageId: id,
        payload: {
          configurationKey: [
            { key: "MeterValueSampleInterval", readonly: false, value: "30" },
            { key: "NumberOfConnectors", readonly: true, value: "2" },
            { key: "ChargePointIdentity", readonly: false, value: "CP1" },
          ],
        },
      },
    ];
    const c = convertTraceToScenario(rec);
    if (!c.ok) throw new Error(c.message);
    const set = c.scenario.nodes.filter((x) => x.type === "configSet");
    expect(set.map((x) => [x.data.key, x.data.value])).toEqual([
      ["MeterValueSampleInterval", "30"],
    ]);
    expect(c.report.notExpressed.join("\n")).toContain(
      "1 writable configuration key(s) not set because they do not shape a session",
    );
    expect(c.report.notExpressed.join("\n")).toContain(
      "read-only configuration key(s) the station reported (NumberOfConnectors)",
    );
  });
});

describe("convertTraceToScenario, errors and 2.0.1", () => {
  it("explains what it cannot convert", () => {
    expect(convertTraceToScenario([]).ok).toBe(false);
    const two = [...v16, ...v16.map((x) => ({ ...x, chargePointId: "CP2" }))];
    const r = convertTraceToScenario(two);
    expect(!r.ok && r.message).toContain('"CP1", "CP2"');
    expect(
      convertTraceToScenario(v16.filter((x) => x.action !== "StartTransaction"))
        .ok,
    ).toBe(false);
    expect(
      convertTraceToScenario(v16.map((x) => ({ ...x, ocppVersion: "2.1" }))).ok,
    ).toBe(false);
  });

  const ev = (s: number, payload: unknown) =>
    call(s, "TransactionEvent", payload, { ocppVersion: "2.0.1" });
  const status = (s: number, connectorStatus: string) =>
    call(
      s,
      "StatusNotification",
      { evseId: 1, connectorId: 1, connectorStatus, timestamp: at(s) },
      { ocppVersion: "2.0.1" },
    );
  const mv = (wh: number, context: string) => [
    {
      timestamp: at(0),
      sampledValue: [
        { value: wh, context, measurand: "Energy.Active.Import.Register" },
      ],
    },
  ];
  const v201: InvariantRecord[] = [
    ...call(
      0,
      "BootNotification",
      { chargingStation: { model: "M", vendorName: "V" }, reason: "PowerUp" },
      { ocppVersion: "2.0.1" },
    ),
    ...status(5, "Occupied"),
    ...call(
      6,
      "Authorize",
      { idToken: { idToken: "T9", type: "ISO14443" } },
      { ocppVersion: "2.0.1" },
    ),
    ...ev(7, {
      eventType: "Started",
      evse: { id: 1, connectorId: 1 },
      idToken: { idToken: "T9", type: "ISO14443" },
      transactionInfo: { transactionId: "tx1" },
      meterValue: mv(50, "Transaction.Begin"),
    }),
    ...ev(37, {
      eventType: "Updated",
      evse: { id: 1 },
      transactionInfo: { transactionId: "tx1" },
      meterValue: mv(400, "Sample.Periodic"),
    }),
    ...ev(60, {
      eventType: "Ended",
      evse: { id: 1 },
      transactionInfo: { transactionId: "tx1", stoppedReason: "Local" },
      meterValue: [
        ...mv(50, "Transaction.Begin"),
        ...mv(900, "Transaction.End"),
      ],
    }),
    ...status(62, "Available"),
  ];
  it("converts a 2.0.1 session", () => {
    const r = convertTraceToScenario(v201);
    if (!r.ok) throw new Error(r.message);
    expect(types(r)).toEqual([
      "start",
      "connectorPlug:plugin",
      "delay",
      "meterValue",
      "transaction:start",
      "delay",
      "meterValue",
      "delay",
      "meterValue",
      "transaction:stop",
      "delay",
      "connectorPlug:plugout",
      "end",
    ]);
    const values = r.scenario.nodes
      .filter((x) => x.type === "meterValue")
      .map((x) => [x.data.value, x.data.sendMessage]);
    expect(values).toEqual([
      [50, false],
      [400, true],
      [900, false],
    ]);
    expect(
      r.scenario.nodes.find((x) => x.data.action === "stop")?.data.stopReason,
    ).toBe("Local");
    expect(r.scenario.ocppVersions).toEqual(["2.0.1"]);
  });
});
