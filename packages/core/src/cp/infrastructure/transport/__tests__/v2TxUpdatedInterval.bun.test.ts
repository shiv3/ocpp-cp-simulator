import { afterEach, describe, expect, it } from "bun:test";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { drainMicrotasks, VirtualClock } from "../../../shared/clock";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { Rig } from "../../../../test/goldenWire/rig";
import { payloadGuard } from "../../../shared/ocppPayloads";

const isValidTransactionEventRequestV201 = payloadGuard(
  "2.0.1",
  "TransactionEvent",
  "request",
);
const isValidTransactionEventRequestV21 = payloadGuard(
  "2.1",
  "TransactionEvent",
  "request",
);

/**
 * 2.0.1 E02.FR.10 / J02.FR.11: while a transaction runs and
 * `SampledDataCtrlr.TxUpdatedInterval` > 0, the station sends a
 * TransactionEvent(Updated, MeterValuePeriodic) with the
 * `SampledDataCtrlr.TxUpdatedMeasurands` at every interval; at 0 it sends
 * none. The same station-driven sampler as the 1.x MeterValueSampleInterval
 * (#722), on a virtual clock so the intervals are exact.
 */

const VERSIONS = [
  { version: "2.0.1", valid: isValidTransactionEventRequestV201 },
  { version: "2.1", valid: isValidTransactionEventRequestV21 },
] as const;

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function station(version: "2.0.1" | "2.1") {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version,
    memory: true,
    simulation: { clock, seed: "tx-updated-interval" },
  });
  rigs.push(rig);
  const settle = async () => {
    await rig.csms.settle();
    await drainMicrotasks();
  };
  const advance = async (ms: number) => {
    await clock.advanceBy(ms);
    await settle();
  };
  const setVariable = (variable: string, value: string) =>
    rig.csms.call("SetVariables", {
      setVariableData: [
        {
          component: { name: "SampledDataCtrlr" },
          variable: { name: variable },
          attributeValue: value,
        },
      ],
    });
  const charge = async () => {
    rig.plugIn(1);
    await settle();
    rig.cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
    await rig.cp.startTransaction("TAG-E02", 1);
    await settle();
    rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
    await settle();
  };
  const events = () =>
    rig.frames
      .filter((f) => f.dir === "CP>" && f.action === "TransactionEvent")
      .map((f) => f.payload as TransactionEventRequestV201);
  const periodic = () =>
    events().filter(
      (e) =>
        e.eventType === "Updated" && e.triggerReason === "MeterValuePeriodic",
    );
  const startedAt = () =>
    Date.parse(events().find((e) => e.eventType === "Started")!.timestamp);
  return { rig, clock, advance, setVariable, charge, periodic, startedAt };
}

describe("2.x periodic TransactionEvent(Updated) at TxUpdatedInterval (E02.FR.10, J02.FR.11)", () => {
  for (const v of VERSIONS) {
    it(`${v.version}: one Updated / MeterValuePeriodic with the TxUpdatedMeasurands every interval`, async () => {
      const s = await station(v.version);
      await s.setVariable("TxUpdatedInterval", "10");
      await s.setVariable(
        "TxUpdatedMeasurands",
        "Energy.Active.Import.Register,Power.Active.Import",
      );
      await s.charge();
      const t0 = s.startedAt();

      await s.advance(35_000);

      const updates = s.periodic();
      expect(updates.map((u) => Date.parse(u.timestamp) - t0)).toEqual([
        10_000, 20_000, 30_000,
      ]);
      for (const u of updates) {
        expect(v.valid(u)).toBe(true);
        expect(u.evse).toMatchObject({ id: 1 });
        const samples = u.meterValue!.flatMap((m) => m.sampledValue);
        expect(samples.every((x) => x.context === "Sample.Periodic")).toBe(
          true,
        );
        expect(
          new Set(
            samples.map((x) => x.measurand ?? "Energy.Active.Import.Register"),
          ),
        ).toEqual(
          new Set(["Energy.Active.Import.Register", "Power.Active.Import"]),
        );
      }
      // Each one is a new event of the transaction (E02.FR.10, seqNo order).
      const seq = updates.map((u) => u.seqNo);
      expect([...seq].sort((a, b) => a - b)).toEqual(seq);
    });

    it(`${v.version}: TxUpdatedInterval 0 sends no periodic Updated`, async () => {
      const s = await s0(v.version);
      await s.advance(300_000);
      expect(s.periodic()).toHaveLength(0);
    });

    it(`${v.version}: a new TxUpdatedInterval re-arms the running transaction; 0 stops it`, async () => {
      const s = await station(v.version);
      await s.setVariable("TxUpdatedInterval", "30");
      await s.charge();
      const t0 = s.startedAt();
      await s.advance(65_000);
      expect(s.periodic()).toHaveLength(2);

      await s.setVariable("TxUpdatedInterval", "20");
      await s.advance(45_000);
      expect(s.periodic().map((u) => Date.parse(u.timestamp) - t0)).toEqual([
        30_000, 60_000, 85_000, 105_000,
      ]);

      await s.setVariable("TxUpdatedInterval", "0");
      await s.advance(100_000);
      expect(s.periodic()).toHaveLength(4);
    });

    it(`${v.version}: a running auto-meter curve moves the register, the interval alone sends`, async () => {
      const s = await station(v.version);
      await s.setVariable("TxUpdatedInterval", "20");
      s.rig.cp.getConnector(1)!.autoMeterValueConfig = {
        enabled: true,
        intervalSeconds: 5,
        autoCalculateInterval: false,
        curvePoints: [
          { time: 0, value: 0 },
          { time: 3600, value: 36 },
        ],
      };
      await s.charge();
      const t0 = s.startedAt();
      await s.advance(61_000);

      const updates = s.periodic();
      expect(updates.map((u) => Date.parse(u.timestamp) - t0)).toEqual([
        20_000, 40_000, 60_000,
      ]);
      const register = (u: TransactionEventRequestV201) =>
        Number(
          u
            .meterValue!.flatMap((m) => m.sampledValue)
            .find(
              (x) =>
                (x.measurand ?? "Energy.Active.Import.Register") ===
                "Energy.Active.Import.Register",
            )!.value,
        );
      // The curve adds 10 Wh/s: the register read at each sample has moved.
      const readings = updates.map(register);
      expect(readings[1]).toBeGreaterThan(readings[0]);
      expect(readings[2]).toBeGreaterThan(readings[1]);
    });
  }
});

async function s0(version: "2.0.1" | "2.1") {
  const s = await station(version);
  await s.setVariable("TxUpdatedInterval", "0");
  await s.charge();
  return s;
}
