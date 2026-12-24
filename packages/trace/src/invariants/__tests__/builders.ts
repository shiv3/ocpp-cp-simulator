// Small builders for synthetic trace v1.1 records in the invariant tests.
import type { InvariantRecord } from "../types";

const T0 = Date.parse("2030-01-01T00:00:00.000Z");
export const at = (s: number) => new Date(T0 + s * 1000).toISOString();

export class TraceBuilder {
  readonly records: InvariantRecord[] = [];
  private n = 0;
  constructor(private readonly version: "1.6" | "2.0.1" = "1.6") {}

  /** A CP CALL and its CSMS answer. */
  cp(action: string, payload: unknown, answer: unknown = {}, s?: number): this {
    const id = `m${++this.n}`;
    const ts = s === undefined ? {} : { timestamp: at(s) };
    this.records.push({
      ...ts,
      ocppVersion: this.version,
      chargePointId: "CP1",
      direction: "cp-to-csms",
      messageType: "CALL",
      messageId: id,
      action,
      payload,
    });
    this.records.push({
      ...ts,
      ocppVersion: this.version,
      chargePointId: "CP1",
      direction: "csms-to-cp",
      messageType: "CALLRESULT",
      messageId: id,
      action,
      payload: answer,
    });
    return this;
  }

  /** A CSMS CALL and the station's answer. */
  csms(
    action: string,
    payload: unknown,
    answer: unknown = { status: "Accepted" },
    s?: number,
  ): this {
    const id = `c${++this.n}`;
    const ts = s === undefined ? {} : { timestamp: at(s) };
    this.records.push({
      ...ts,
      ocppVersion: this.version,
      chargePointId: "CP1",
      direction: "csms-to-cp",
      messageType: "CALL",
      messageId: id,
      action,
      payload,
    });
    this.records.push({
      ...ts,
      ocppVersion: this.version,
      chargePointId: "CP1",
      direction: "cp-to-csms",
      messageType: "CALLRESULT",
      messageId: id,
      action,
      payload: answer,
    });
    return this;
  }

  status16(connectorId: number, status: string): this {
    return this.cp("StatusNotification", {
      connectorId,
      errorCode: "NoError",
      status,
    });
  }

  start16(txId: number, meterStart: number, s: number, connectorId = 1): this {
    return this.cp(
      "StartTransaction",
      { connectorId, idTag: "T", meterStart, timestamp: at(s) },
      { transactionId: txId, idTagInfo: { status: "Accepted" } },
      s,
    );
  }

  meter16(
    txId: number,
    s: number,
    values: Record<string, string | [string, string]>,
    connectorId = 1,
  ): this {
    return this.cp(
      "MeterValues",
      {
        connectorId,
        transactionId: txId,
        meterValue: [{ timestamp: at(s), sampledValue: sv16(values) }],
      },
      {},
      s,
    );
  }

  stop16(txId: number, meterStop: number, s: number): this {
    return this.cp(
      "StopTransaction",
      { transactionId: txId, meterStop, timestamp: at(s) },
      {},
      s,
    );
  }
}

/** `{"Energy.Active.Import.Register": "100", "Power.Active.Import@L1": "3000", SoC: ["40", "Percent"]}` */
export function sv16(values: Record<string, string | [string, string]>) {
  return Object.entries(values).map(([key, v]) => {
    const [measurand, phase] = key.split("@");
    const [value, unit] = Array.isArray(v) ? v : [v, defaultUnit(measurand)];
    return {
      value,
      context: "Sample.Periodic",
      measurand,
      unit,
      ...(phase ? { phase } : {}),
    };
  });
}

function defaultUnit(measurand: string): string {
  if (measurand.startsWith("Energy")) return "Wh";
  if (measurand.startsWith("Power.Active") || measurand === "Power.Offered")
    return "W";
  if (measurand.startsWith("Current")) return "A";
  if (measurand === "Voltage") return "V";
  if (measurand === "SoC") return "Percent";
  return "";
}
