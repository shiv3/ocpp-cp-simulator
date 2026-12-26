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
  it("lists the records the reader had to leave out", () => {
    const c = convertTraceToScenario(v16, { skippedRecords: 2 });
    expect(c.ok && c.report.notExpressed.join("\n")).toContain(
      "2 record(s) without a messageType",
    );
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
  it("2.0.1: says that a meter step is a MeterValues message, not a TransactionEvent", () => {
    const c = convertTraceToScenario(v201);
    expect(c.ok && c.report.notExpressed.join("\n")).toContain(
      "TransactionEvent Updated",
    );
  });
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

describe("convertTraceToScenario: what real stations send", () => {
  const ev = (s: number, payload: unknown) =>
    call(s, "TransactionEvent", payload, { ocppVersion: "2.0.1" });
  const reading = (wh: number, context = "Sample.Periodic") => [
    {
      timestamp: at(0),
      sampledValue: [
        { value: wh, context, measurand: "Energy.Active.Import.Register" },
      ],
    },
  ];
  const started = (s: number, tx: string, evse: unknown) =>
    ev(s, {
      eventType: "Started",
      ...(evse ? { evse } : {}),
      idToken: { idToken: "T1", type: "ISO14443" },
      transactionInfo: { transactionId: tx },
      meterValue: reading(10, "Transaction.Begin"),
    });
  const notExpressed = (r: ReturnType<typeof convertTraceToScenario>) =>
    r.ok ? r.report.notExpressed.join("\n") : "";

  it("2.0.1: Updated and Ended without evse follow their Started", () => {
    const r = convertTraceToScenario([
      ...started(1, "tx1", { id: 1, connectorId: 1 }),
      ...ev(31, {
        eventType: "Updated",
        transactionInfo: { transactionId: "tx1" },
        meterValue: reading(400),
      }),
      ...ev(61, {
        eventType: "Ended",
        transactionInfo: { transactionId: "tx1", stoppedReason: "Local" },
        meterValue: reading(900, "Transaction.End"),
      }),
    ]);
    expect(types(r)).toEqual(
      expect.arrayContaining(["transaction:start", "transaction:stop"]),
    );
    if (!r.ok) throw new Error(r.message);
    expect(
      r.scenario.nodes
        .filter((x) => x.type === "meterValue")
        .map((x) => x.data.value),
    ).toEqual([10, 400, 900]);
    expect(
      r.scenario.nodes.find((x) => x.data.action === "stop")?.data.stopReason,
    ).toBe("Local");
  });

  it("2.0.1: a Started without evse is listed, and so are messages of a transaction it never saw", () => {
    const r = convertTraceToScenario([
      ...started(1, "tx1", { id: 1 }),
      ...started(5, "tx2", undefined),
      ...ev(31, {
        eventType: "Updated",
        transactionInfo: { transactionId: "tx2" },
        meterValue: reading(400),
      }),
      ...ev(41, {
        eventType: "Updated",
        transactionInfo: { transactionId: "old" },
        meterValue: reading(500),
      }),
      ...ev(61, {
        eventType: "Ended",
        transactionInfo: { transactionId: "old", stoppedReason: "Local" },
      }),
    ]);
    const text = notExpressed(r);
    expect(text).toContain("1 TransactionEvent Started without evse");
    expect(text).toContain(
      "3 TransactionEvent Updated/Ended message(s) of a transaction whose connector is unknown",
    );
  });

  it("1.6: a reused message id does not give a start the reply of another", () => {
    const withId = (id: string, rs: InvariantRecord[]) =>
      rs.map((x) => ({ ...x, messageId: id }));
    const rec: InvariantRecord[] = [
      ...withId(
        "5",
        call(1, "StartTransaction", {
          connectorId: 1,
          idTag: "A",
          meterStart: 0,
        }),
      ).slice(0, 1),
      {
        ocppVersion: "1.6",
        chargePointId: "CP1",
        timestamp: at(1),
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "5",
        payload: { transactionId: 7, idTagInfo: { status: "Accepted" } },
      },
      ...call(20, "StopTransaction", {
        transactionId: 7,
        meterStop: 100,
        reason: "Local",
      }),
      // reboot: the counter restarts
      ...withId(
        "5",
        call(100, "StartTransaction", {
          connectorId: 2,
          idTag: "B",
          meterStart: 0,
        }),
      ).slice(0, 1),
      {
        ocppVersion: "1.6",
        chargePointId: "CP1",
        timestamp: at(100),
        direction: "csms-to-cp",
        messageType: "CALLRESULT",
        messageId: "5",
        payload: { transactionId: 9, idTagInfo: { status: "Accepted" } },
      },
      ...call(120, "StopTransaction", {
        transactionId: 9,
        meterStop: 50,
        reason: "Remote",
      }),
    ];
    const r = convertTraceToScenario(rec, { connectorId: 1 });
    expect(types(r)).toContain("transaction:stop");
    if (!r.ok) throw new Error(r.message);
    expect(
      r.scenario.nodes.find((x) => x.data.action === "stop")?.data.stopReason,
    ).toBe("Local");
  });

  it("1.6: a stop or meter value of a transaction started before the recording is listed", () => {
    const r = convertTraceToScenario([
      ...v16,
      ...call(95, "MeterValues", {
        connectorId: 1,
        transactionId: 99,
        meterValue: [{ timestamp: at(95), sampledValue: [sv("5")] }],
      }),
      ...call(96, "MeterValues", {
        connectorId: 1,
        meterValue: [{ timestamp: at(96), sampledValue: [sv("6")] }],
      }),
      ...call(97, "StopTransaction", {
        transactionId: 98,
        meterStop: 5,
        reason: "Local",
      }),
    ]);
    const text = notExpressed(r);
    expect(text).toContain(
      "1 StopTransaction message(s) of a transaction that was not started in the recording",
    );
    expect(text).toContain(
      "2 MeterValues message(s) outside a transaction of the converted connector",
    );
  });
});

describe("convertTraceToScenario: CALLERROR", () => {
  it("lists the CALLERRORs of the recording and still converts", () => {
    const withError: InvariantRecord[] = [
      ...call(1, "Authorize", { idTag: "T1" }).map((r) =>
        r.messageType === "CALLRESULT"
          ? ({
              ...r,
              messageType: "CALLERROR",
              payload: undefined,
              error: { code: "NotSupported", description: "no", details: {} },
            } as InvariantRecord)
          : r,
      ),
      ...v16,
    ];
    const r = convertTraceToScenario(withError);
    if (!r.ok) throw new Error(r.message);
    expect(r.report.notExpressed.join("\n")).toContain(
      "1 message(s) answered with a CALLERROR (1 x NotSupported)",
    );
  });
});
