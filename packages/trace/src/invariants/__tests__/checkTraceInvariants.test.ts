import { describe, expect, it } from "vitest";
import { checkTraceInvariants } from "../checkTraceInvariants";
import type { InvariantId } from "../types";
import { at, TraceBuilder } from "./builders";

const ids = (r: ReturnType<typeof checkTraceInvariants>) =>
  r.violations.map((v) => v.invariant);
const only = (id: InvariantId, extra = {}) => ({ only: [id], ...extra });

/** A clean 1.6 session at 11 kW for 120 s, sampled every 60 s. */
function clean16(): TraceBuilder {
  return new TraceBuilder()
    .cp("BootNotification", {}, { status: "Accepted" })
    .status16(1, "Available")
    .status16(1, "Preparing")
    .start16(1, 1000, 0)
    .status16(1, "Charging")
    .meter16(1, 60, {
      "Energy.Active.Import.Register": "1183",
      "Power.Active.Import": "11000",
    })
    .meter16(1, 120, {
      "Energy.Active.Import.Register": "1366",
      "Power.Active.Import": "11000",
    })
    .stop16(1, 1366, 120)
    .status16(1, "Finishing")
    .status16(1, "Available");
}

describe("checkTraceInvariants", () => {
  it("passes a clean 1.6 session and counts what it checked", () => {
    const r = checkTraceInvariants(clean16().records, { sampleIntervalS: 60 });
    expect(r.violations).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.summary["energy.monotonic"].checked).toBeGreaterThan(0);
    expect(r.summary["energy.integral"].checked).toBe(1);
    expect(r.summary["status.transition"].checked).toBeGreaterThan(0);
    expect(r.summary["meter.timestamps"].checked).toBeGreaterThan(0);
  });

  describe("energy.monotonic", () => {
    it("flags a register that goes backwards, with both records", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": "500" })
        .meter16(1, 120, { "Energy.Active.Import.Register": "400" });
      const r = checkTraceInvariants(b.records, only("energy.monotonic"));
      expect(ids(r)).toEqual(["energy.monotonic"]);
      expect(r.violations[0].values).toMatchObject({
        before: 500,
        after: 400,
        dropWh: 100,
      });
      expect(r.violations[0].records.map((x) => x.record.action)).toEqual([
        "MeterValues",
        "MeterValues",
      ]);
    });

    it("flags a meterStop below the last sample and a sample below meterStart", () => {
      const b = new TraceBuilder()
        .start16(1, 1000, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": "900" })
        .stop16(1, 800, 120);
      const r = checkTraceInvariants(b.records, only("energy.monotonic"));
      expect(r.violations).toHaveLength(2);
    });

    it("compares kWh and Wh and tolerates the written rounding", () => {
      const b = new TraceBuilder()
        .start16(1, 1450, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": ["1.4", "kWh"] }) // 1400 +- 50 Wh
        .meter16(1, 120, { "Energy.Active.Import.Register": "1500" });
      expect(checkTraceInvariants(b.records, only("energy.monotonic")).ok).toBe(
        true,
      );
    });
  });

  describe("energy.integral", () => {
    it("flags energy that does not follow the power", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, {
          "Energy.Active.Import.Register": "100",
          "Power.Active.Import": "11000",
        })
        .meter16(1, 120, {
          "Energy.Active.Import.Register": "200",
          "Power.Active.Import": "11000",
        });
      const r = checkTraceInvariants(b.records, only("energy.integral"));
      expect(ids(r)).toEqual(["energy.integral"]);
      expect(r.violations[0].values).toMatchObject({
        deltaWh: 100,
        seconds: 60,
      });
      expect(Number(r.violations[0].values!.minWh)).toBeGreaterThan(170);
    });

    it("accepts a ramp between the two readings", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, {
          "Energy.Active.Import.Register": "0",
          "Power.Active.Import": "0",
        })
        .meter16(1, 120, {
          "Energy.Active.Import.Register": "92",
          "Power.Active.Import": "11000",
        });
      expect(checkTraceInvariants(b.records, only("energy.integral")).ok).toBe(
        true,
      );
    });

    it("lowers the bound to 0 when the status changed in between", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, {
          "Energy.Active.Import.Register": "0",
          "Power.Active.Import": "11000",
        })
        .status16(1, "SuspendedEV")
        .status16(1, "Charging")
        .meter16(1, 120, {
          "Energy.Active.Import.Register": "20",
          "Power.Active.Import": "11000",
        });
      expect(checkTraceInvariants(b.records, only("energy.integral")).ok).toBe(
        true,
      );
    });

    it("is not evaluated without timestamps", () => {
      const b = new TraceBuilder().start16(1, 0, 0);
      b.cp("MeterValues", {
        connectorId: 1,
        transactionId: 1,
        meterValue: [
          {
            timestamp: "<ts>",
            sampledValue: [
              { value: "1", measurand: "Energy.Active.Import.Register" },
              { value: "5", measurand: "Power.Active.Import", unit: "W" },
            ],
          },
        ],
      });
      b.cp("MeterValues", {
        connectorId: 1,
        transactionId: 1,
        meterValue: [
          {
            timestamp: "<ts>",
            sampledValue: [
              { value: "999", measurand: "Energy.Active.Import.Register" },
              { value: "5", measurand: "Power.Active.Import", unit: "W" },
            ],
          },
        ],
      });
      const r = checkTraceInvariants(b.records, only("energy.integral"));
      expect(r.ok).toBe(true);
      expect(r.summary["energy.integral"].notEvaluated).toBe(1);
    });
  });

  describe("soc.consistent", () => {
    const soc = (capacity?: number) => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": "0", SoC: "50" })
        .meter16(1, 3660, {
          "Energy.Active.Import.Register": "10000",
          SoC: "70",
        });
      return checkTraceInvariants(
        b.records,
        only("soc.consistent", capacity ? { batteryCapacityWh: capacity } : {}),
      );
    };
    it("accepts SoC that follows energy / capacity", () => {
      expect(soc(50_000).ok).toBe(true); // 20 % of 50 kWh = 10 kWh
    });
    it("flags SoC that rises faster than the energy allows", () => {
      const r = soc(20_000); // 20 % of 20 kWh = 4 kWh: fine (losses) ... but
      expect(r.ok).toBe(false); // 4 kWh stored < 0.8 * 10 kWh metered
      expect(soc(100_000).ok).toBe(false); // 20 kWh stored > 10 kWh metered
    });
    it("without a capacity only checks range and direction", () => {
      const r = soc();
      expect(r.ok).toBe(true);
      expect(r.summary["soc.consistent"].notEvaluated).toBeGreaterThan(0);
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": "0", SoC: "50" })
        .meter16(1, 120, { "Energy.Active.Import.Register": "100", SoC: "48" });
      expect(
        ids(checkTraceInvariants(b.records, only("soc.consistent"))),
      ).toEqual(["soc.consistent"]);
    });
  });

  describe("limit.power", () => {
    it("flags power above Power.Offered and the rating", () => {
      const b = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, {
        "Power.Active.Import": "8000",
        "Power.Offered": "7400",
      });
      const r = checkTraceInvariants(
        b.records,
        only("limit.power", { maxPowerW: 7400 }),
      );
      expect(r.violations).toHaveLength(2);
    });

    it("flags power above a W profile in force and not before it was set", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, { "Power.Active.Import": "11000" })
        .csms(
          "SetChargingProfile",
          {
            connectorId: 1,
            csChargingProfiles: {
              chargingProfileId: 1,
              stackLevel: 0,
              chargingProfilePurpose: "TxDefaultProfile",
              chargingProfileKind: "Absolute",
              chargingSchedule: {
                chargingRateUnit: "W",
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
              },
            },
          },
          undefined,
          70,
        )
        .meter16(1, 120, { "Power.Active.Import": "11000" });
      const r = checkTraceInvariants(b.records, only("limit.power"));
      expect(ids(r)).toEqual(["limit.power"]);
      expect(r.violations[0].values).toMatchObject({
        actual: 11000,
        limit: 7000,
        purpose: "TxDefaultProfile",
      });
      expect(r.violations[0].records[0].record.action).toBe(
        "SetChargingProfile",
      );
    });

    it("gives the station the grace period to apply a lower limit", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .csms(
          "SetChargingProfile",
          {
            connectorId: 1,
            csChargingProfiles: {
              chargingProfileId: 1,
              stackLevel: 0,
              chargingProfilePurpose: "TxDefaultProfile",
              chargingProfileKind: "Absolute",
              chargingSchedule: {
                chargingRateUnit: "W",
                chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
              },
            },
          },
          undefined,
          59.5,
        )
        .meter16(1, 60, { "Power.Active.Import": "11000" });
      expect(checkTraceInvariants(b.records, only("limit.power")).ok).toBe(
        true,
      );
    });

    it("ignores a rejected profile and a cleared one", () => {
      const profile = {
        connectorId: 1,
        csChargingProfiles: {
          chargingProfileId: 1,
          stackLevel: 0,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Absolute",
          chargingSchedule: {
            chargingRateUnit: "W",
            chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
          },
        },
      };
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .csms("SetChargingProfile", profile, { status: "Rejected" }, 10)
        .meter16(1, 60, { "Power.Active.Import": "11000" })
        .csms("SetChargingProfile", profile, undefined, 70)
        .csms("ClearChargingProfile", { id: 1 }, undefined, 80)
        .meter16(1, 120, { "Power.Active.Import": "11000" });
      expect(checkTraceInvariants(b.records, only("limit.power")).ok).toBe(
        true,
      );
    });

    it("checks an A profile against the phase currents, TxProfile over TxDefault", () => {
      const tx = (limit: number, purpose: string, id: number) => ({
        connectorId: 1,
        csChargingProfiles: {
          chargingProfileId: id,
          transactionId: 1,
          stackLevel: 0,
          chargingProfilePurpose: purpose,
          chargingProfileKind: "Relative",
          chargingSchedule: {
            chargingRateUnit: "A",
            chargingSchedulePeriod: [{ startPeriod: 0, limit }],
          },
        },
      });
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .csms("SetChargingProfile", tx(10, "TxDefaultProfile", 1), undefined, 1)
        .csms("SetChargingProfile", tx(16, "TxProfile", 2), undefined, 2)
        .meter16(1, 60, {
          "Current.Import@L1": "15.9",
          "Current.Import@L2": "15.9",
          "Current.Import@L3": "15.9",
        })
        .meter16(1, 120, {
          "Current.Import@L1": "17",
          "Current.Import@L2": "15.9",
          "Current.Import@L3": "15.9",
        });
      const r = checkTraceInvariants(b.records, only("limit.power"));
      expect(r.violations).toHaveLength(1);
      expect(r.violations[0].values).toMatchObject({
        actual: 17,
        limit: 16,
        purpose: "TxProfile",
      });
    });

    it("ends a schedule at its duration and follows the periods", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .csms(
          "SetChargingProfile",
          {
            connectorId: 0,
            csChargingProfiles: {
              chargingProfileId: 3,
              stackLevel: 0,
              chargingProfilePurpose: "ChargePointMaxProfile",
              chargingProfileKind: "Absolute",
              chargingSchedule: {
                startSchedule: at(0),
                duration: 100,
                chargingRateUnit: "W",
                chargingSchedulePeriod: [
                  { startPeriod: 0, limit: 11000 },
                  { startPeriod: 50, limit: 5000 },
                ],
              },
            },
          },
          undefined,
          0,
        )
        .meter16(1, 30, { "Power.Active.Import": "11000" })
        .meter16(1, 60, { "Power.Active.Import": "6000" })
        .meter16(1, 120, { "Power.Active.Import": "22000" });
      const r = checkTraceInvariants(b.records, only("limit.power"));
      expect(r.violations.map((v) => v.values!.actual)).toEqual([6000]);
    });
  });

  describe("electrical.phases", () => {
    it("accepts the default three-phase sample and flags P above V x I", () => {
      const good = {
        "Power.Active.Import": "11000",
        "Power.Active.Import@L1": "3666",
        "Power.Active.Import@L2": "3666",
        "Power.Active.Import@L3": "3666",
        "Current.Import@L1": "15.9",
        "Current.Import@L2": "15.9",
        "Current.Import@L3": "15.9",
      };
      const b = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, good);
      expect(
        checkTraceInvariants(b.records, only("electrical.phases")).ok,
      ).toBe(true);
      const bad = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, {
        ...good,
        "Voltage@L1-N": "230",
        "Current.Import@L1": "10",
      });
      const r = checkTraceInvariants(bad.records, only("electrical.phases"));
      expect(r.violations.map((v) => v.message)).toEqual([
        expect.stringContaining("L1: P 3666 W against V 230 V x I 10 A"),
      ]);
    });

    it("flags phase powers that do not add up to the total", () => {
      const b = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, {
        "Power.Active.Import": "11000",
        "Power.Active.Import@L1": "1000",
        "Power.Active.Import@L2": "1000",
        "Power.Active.Import@L3": "1000",
      });
      expect(
        ids(checkTraceInvariants(b.records, only("electrical.phases"))),
      ).toEqual(["electrical.phases"]);
    });

    it("checks a DC total against V x I", () => {
      const b = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, {
        "Power.Active.Import": "150000",
        Voltage: "400",
        "Current.Import": "100",
      });
      expect(
        ids(checkTraceInvariants(b.records, only("electrical.phases"))),
      ).toEqual(["electrical.phases"]);
      const ok = new TraceBuilder().start16(1, 0, 0).meter16(1, 60, {
        "Power.Active.Import": "150000",
        Voltage: "400",
        "Current.Import": "375",
      });
      expect(
        checkTraceInvariants(ok.records, only("electrical.phases")).ok,
      ).toBe(true);
    });
  });

  describe("meter.timestamps", () => {
    it("flags samples out of order and gaps off the interval", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .meter16(1, 60, { "Energy.Active.Import.Register": "1" })
        .meter16(1, 50, { "Energy.Active.Import.Register": "2" })
        .meter16(1, 200, { "Energy.Active.Import.Register": "3" });
      const r = checkTraceInvariants(
        b.records,
        only("meter.timestamps", { sampleIntervalS: 60 }),
      );
      expect(r.violations.map((v) => v.message)).toEqual([
        expect.stringContaining("reported after"),
        expect.stringContaining("periodic sample -10 s after the previous one"),
        expect.stringContaining("periodic sample 150 s after the previous one"),
      ]);
    });

    it("reads MeterValueSampleInterval from an accepted ChangeConfiguration", () => {
      const b = new TraceBuilder()
        .csms("ChangeConfiguration", {
          key: "MeterValueSampleInterval",
          value: "30",
        })
        .start16(1, 0, 0)
        .meter16(1, 30, { "Energy.Active.Import.Register": "1" })
        .meter16(1, 61, { "Energy.Active.Import.Register": "2" });
      const r = checkTraceInvariants(b.records, only("meter.timestamps"));
      expect(r.ok).toBe(true);
      expect(r.summary["meter.timestamps"].checked).toBe(3);
    });
  });

  describe("the begin reading TransactionEvent(Ended) repeats (2.0.1 E06.FR.11)", () => {
    type Entry = readonly [
      seconds: number,
      context: string,
      value: number,
      unit?: "Wh" | "kWh",
    ];
    const meterValue = (entries: readonly Entry[]) =>
      entries.map(([s, context, value, unit = "Wh"]) => ({
        timestamp: at(s),
        sampledValue: [{ value, context, unitOfMeasure: { unit } }],
      }));
    /** Started at 0 with 1000 Wh, Updated at 60 and 120, Ended at 120. */
    const session = (
      ended: readonly Entry[],
      started: readonly Entry[] = [[0, "Transaction.Begin", 1, "kWh"]],
      updated: readonly Entry[] = [
        [60, "Sample.Periodic", 1100],
        [120, "Sample.Periodic", 1200],
      ],
    ) => {
      const b = new TraceBuilder("2.0.1");
      let seqNo = 0;
      const send = (eventType: string, s: number, entries: readonly Entry[]) =>
        b.cp("TransactionEvent", {
          eventType,
          timestamp: at(s),
          triggerReason: "Authorized",
          seqNo: seqNo++,
          transactionInfo: { transactionId: "tx-1" },
          evse: { id: 1, connectorId: 1 },
          ...(entries.length > 0 ? { meterValue: meterValue(entries) } : {}),
        });
      send("Started", 0, started);
      for (const u of updated) send("Updated", u[0], [u]);
      send("Ended", 120, ended);
      return b;
    };
    const messages = (b: TraceBuilder, id: InvariantId) =>
      checkTraceInvariants(
        b.records,
        only(id, { sampleIntervalS: 60 }),
      ).violations.map((v) => v.message);
    const END: Entry = [120, "Transaction.End", 1.2, "kWh"];

    it("is accepted, in Wh as in kWh", () => {
      const b = session([[0, "Transaction.Begin", 1000], END]);
      expect(messages(b, "meter.timestamps")).toEqual([]);
      expect(messages(b, "energy.monotonic")).toEqual([]);
      expect(checkTraceInvariants(b.records).violations).toEqual([]);
    });

    it("stands at the start also in a trace without timestamps", () => {
      const b = session([[0, "Transaction.Begin", 1000], END]);
      const masked = JSON.parse(
        JSON.stringify(b.records).replaceAll(
          /"timestamp":"[^"]*"/g,
          '"timestamp":"<ts>"',
        ),
      ) as typeof b.records;
      expect(checkTraceInvariants(masked).violations).toEqual([]);
    });

    it("must not be later than a reading already reported", () => {
      expect(
        messages(
          session([[30, "Transaction.Begin", 1000], END]),
          "meter.timestamps",
        ),
      ).toEqual([
        expect.stringContaining("is later than a sample already reported"),
      ]);
    });

    it("must come before the end reading in its message", () => {
      expect(
        messages(
          session([END, [0, "Transaction.Begin", 1000]]),
          "meter.timestamps",
        ),
      ).toEqual([expect.stringContaining("reported after")]);
      // Also when nothing was reported before Ended.
      expect(
        messages(
          session(
            [
              [90, "Transaction.Begin", 1000],
              [80, "Transaction.End", 1000],
            ],
            [],
            [],
          ),
          "meter.timestamps",
        ),
      ).toContainEqual(expect.stringContaining("reported after"));
    });

    it("must have the register already reported for the begin, higher or lower", () => {
      for (const value of [1002, 998]) {
        expect(
          messages(
            session(
              [[0, "Transaction.Begin", value], END],
              [[0, "Transaction.Begin", 1000]],
            ),
            "energy.monotonic",
          ),
        ).toContainEqual(
          expect.stringContaining(
            `at the transaction begin was reported as 1000 Wh and in Ended as ${value} Wh`,
          ),
        );
      }
    });

    it("leaves any other late sample a violation", () => {
      // A late sample of a context that is neither the begin reading nor the
      // sampled history (Sample.Periodic / Sample.Clock) in Ended, and a begin
      // reading that an Updated event repeats.
      expect(
        messages(session([[30, "Trigger", 1050], END]), "meter.timestamps"),
      ).toEqual([expect.stringContaining("reported after")]);
      expect(
        messages(
          session([END], undefined, [
            [60, "Sample.Periodic", 1100],
            [0, "Transaction.Begin", 1000],
            [120, "Sample.Periodic", 1200],
          ]),
          "meter.timestamps",
        ),
      ).toContainEqual(expect.stringContaining("reported after"));
    });

    it("accepts the sampled history Ended carries for TxEndedInterval (E06)", () => {
      // TxEndedInterval 30 s against a 60 s TxUpdatedInterval: Ended repeats
      // the transaction's history, older than what Updated events reported.
      const b = session([
        [0, "Transaction.Begin", 1000],
        [30, "Sample.Periodic", 1050],
        [60, "Sample.Periodic", 1100],
        [90, "Sample.Periodic", 1150],
        [120, "Sample.Periodic", 1200],
        END,
      ]);
      expect(messages(b, "meter.timestamps")).toEqual([]);
      expect(messages(b, "energy.monotonic")).toEqual([]);
      expect(checkTraceInvariants(b.records).violations).toEqual([]);
    });

    it("accepts the aligned history of TxEndedAlignedInterval, but keeps it in order", () => {
      expect(
        messages(
          session([
            [0, "Transaction.Begin", 1000],
            [30, "Sample.Clock", 1050],
            [90, "Sample.Clock", 1150],
            END,
          ]),
          "meter.timestamps",
        ),
      ).toEqual([]);
      expect(
        messages(
          session([
            [0, "Transaction.Begin", 1000],
            [90, "Sample.Periodic", 1150],
            [30, "Sample.Periodic", 1050],
            END,
          ]),
          "meter.timestamps",
        ),
      ).toEqual([expect.stringContaining("reported after")]);
    });

    it("is not excused when other readings share its meter value", () => {
      const b = session([[0, "Transaction.Begin", 1000], END]);
      const ended = b.records.at(-2)!.payload as {
        meterValue: { sampledValue: unknown[] }[];
      };
      ended.meterValue[0]!.sampledValue.push({
        value: 230,
        measurand: "Voltage",
        context: "Sample.Periodic",
        unitOfMeasure: { unit: "V" },
      });
      expect(messages(b, "meter.timestamps")).toContainEqual(
        expect.stringContaining("reported after"),
      );
    });

    it("is held to the limit in force at the start, not at the end", () => {
      const b = session([[0, "Transaction.Begin", 1000], END]);
      const ended = b.records.at(-2)!.payload as {
        meterValue: { sampledValue: unknown[] }[];
      };
      ended.meterValue[0]!.sampledValue.push({
        value: 11_000,
        measurand: "Power.Active.Import",
        context: "Transaction.Begin",
        unitOfMeasure: { unit: "W" },
      });
      // Accepted after the first Updated; no record or sample time to go by.
      const limit = new TraceBuilder("2.0.1").csms("SetChargingProfile", {
        evseId: 1,
        chargingProfile: {
          id: 1,
          stackLevel: 0,
          chargingProfilePurpose: "TxDefaultProfile",
          chargingProfileKind: "Relative",
          chargingSchedule: [
            {
              id: 1,
              chargingRateUnit: "W",
              chargingSchedulePeriod: [{ startPeriod: 0, limit: 7000 }],
            },
          ],
        },
      });
      b.records.splice(4, 0, ...limit.records);
      expect(messages(b, "limit.power")).toEqual([]);
    });
  });

  describe("transaction.order", () => {
    it("flags 1.6 MeterValues after StopTransaction and a second stop", () => {
      const b = new TraceBuilder()
        .start16(1, 0, 0)
        .stop16(1, 0, 60)
        .meter16(1, 70, { "Energy.Active.Import.Register": "0" })
        .stop16(1, 0, 80);
      const r = checkTraceInvariants(b.records, only("transaction.order"));
      expect(r.violations.map((v) => v.message)).toEqual([
        "MeterValues for transaction 1 sent after its StopTransaction",
        "transaction 1 was stopped 2 times",
      ]);
    });

    it("checks 2.0.1 seqNo: contiguous, Started lowest, Ended highest", () => {
      const ev = (eventType: string, seqNo: number) => ({
        eventType,
        timestamp: at(seqNo),
        triggerReason: "Authorized",
        seqNo,
        transactionInfo: { transactionId: "tx-1" },
        ...(seqNo === 0 ? { evse: { id: 1, connectorId: 1 } } : {}),
      });
      const good = new TraceBuilder("2.0.1")
        .cp("TransactionEvent", ev("Started", 0))
        .cp("TransactionEvent", ev("Updated", 1))
        .cp("TransactionEvent", ev("Ended", 2));
      expect(
        checkTraceInvariants(good.records, only("transaction.order")).ok,
      ).toBe(true);
      const bad = new TraceBuilder("2.0.1")
        .cp("TransactionEvent", ev("Started", 0))
        .cp("TransactionEvent", ev("Updated", 2))
        .cp("TransactionEvent", ev("Ended", 3))
        .cp("TransactionEvent", ev("Updated", 4));
      const r = checkTraceInvariants(bad.records, only("transaction.order"));
      expect(r.violations.map((v) => v.message)).toEqual([
        "Ended has seqNo 3, an Updated event has the higher 4",
        "seqNo jumps from 0 to 2",
      ]);
    });
  });

  describe("status.transition", () => {
    it("flags 1.6 transitions outside the §4.9 table, allows errata B6, resets on boot", () => {
      const b = new TraceBuilder()
        .status16(1, "Available")
        .status16(1, "Finishing") // A -> F: not in the table
        .status16(1, "Preparing")
        .status16(1, "Finishing") // B6 (errata 3.20)
        .cp("BootNotification", {}, { status: "Accepted" })
        .status16(1, "Charging") // first report after a boot: no transition
        .status16(0, "Charging"); // connector 0
      const r = checkTraceInvariants(b.records, only("status.transition"));
      expect(r.violations.map((v) => v.message)).toEqual([
        "Available -> Finishing is not in the 1.6 transition table",
        "connector 0 reported Charging",
      ]);
    });

    it("flags 2.0.1 Occupied -> Reserved", () => {
      const sn = (connectorStatus: string) => ({
        timestamp: at(0),
        connectorStatus,
        evseId: 1,
        connectorId: 1,
      });
      const b = new TraceBuilder("2.0.1")
        .cp("StatusNotification", sn("Available"))
        .cp("StatusNotification", sn("Occupied"))
        .cp("StatusNotification", sn("Reserved"));
      expect(
        checkTraceInvariants(
          b.records,
          only("status.transition"),
        ).violations.map((v) => v.message),
      ).toEqual(["Occupied -> Reserved is not allowed"]);
    });
  });
});
