import { afterEach, describe, expect, it } from "bun:test";
import type { TransactionEventRequest as TransactionEventRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { drainMicrotasks, VirtualClock } from "../../../shared/clock";
import { OCPPStatus } from "../../../domain/types/OcppTypes";
import { Rig } from "../../../../test/goldenWire/rig";

/**
 * One 2.x transaction with the rules that meet in its TransactionEvents: the
 * periodic Updated (E02.FR.10), what Ended carries (E06.FR.11), and the
 * `idToken` of Ended (Part 2 TransactionEventRequest.idToken).
 */

const rigs: Rig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function station(version: "2.0.1" | "2.1") {
  const clock = new VirtualClock();
  const rig = await Rig.create({
    version,
    memory: true,
    simulation: { clock, seed: "tx-event-combined" },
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
  const events = () =>
    rig.frames
      .filter((f) => f.dir === "CP>" && f.action === "TransactionEvent")
      .map((f) => f.payload as TransactionEventRequestV201);
  await rig.csms.call("SetVariables", {
    setVariableData: [
      ["TxUpdatedInterval", "10"],
      ["TxUpdatedMeasurands", "Power.Active.Import"],
    ].map(([name, attributeValue]) => ({
      component: { name: "SampledDataCtrlr" },
      variable: { name },
      attributeValue,
    })),
  });
  rig.plugIn(1);
  await settle();
  return { rig, settle, advance, events };
}

const contextsOf = (event: TransactionEventRequestV201) =>
  event.meterValue?.flatMap((m) =>
    m.sampledValue.map((s) => [s.measurand, s.context]),
  );

const BEGIN_AND_END: ReturnType<typeof contextsOf> = [
  ["Energy.Active.Import.Register", "Transaction.Begin"],
  ["Energy.Active.Import.Register", "Transaction.End"],
];

for (const version of ["2.0.1", "2.1"] as const) {
  describe(`OCPP ${version}: one transaction, its Updated and Ended events`, () => {
    const remote = async (end: "RemoteStop" | "ResetCommand") => {
      const s = await station(version);
      await s.rig.remoteStart("04C0A803", 1);
      await s.settle();
      s.rig.cp.updateConnectorStatus(1, OCPPStatus.Charging);
      await s.advance(25_000);
      if (end === "RemoteStop") await s.rig.remoteStop(1);
      else await s.rig.csms.call("Reset", { type: "Immediate" });
      await s.settle();
      await s.advance(60_000);
      return s.events();
    };

    for (const end of ["RemoteStop", "ResetCommand"] as const) {
      it(`${end}: samples up to the end, then Ended with both readings and no idToken`, async () => {
        const events = await remote(end);
        const periodic = events.filter(
          (e) => e.triggerReason === "MeterValuePeriodic",
        );
        // Two in 25 s, none once the transaction ended.
        expect(periodic.map(contextsOf)).toEqual([
          [["Power.Active.Import", "Sample.Periodic"]],
          [["Power.Active.Import", "Sample.Periodic"]],
        ]);

        const ended = events.at(-1)!;
        expect(ended.eventType).toBe("Ended");
        expect(ended.triggerReason).toBe(end);
        expect(ended.idToken).toBeUndefined();
        // The periodic samples stay out of Ended (TxEndedInterval 0).
        expect(contextsOf(ended)).toEqual(BEGIN_AND_END);
        expect(events.map((e) => e.seqNo)).toEqual(events.map((_, i) => i));
      });
    }

    it("a local stop: Ended names the token of Started, typed the same", async () => {
      const s = await station(version);
      s.rig.cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
      await s.rig.startLocal("TAG-1", 1);
      await s.settle();
      await s.advance(15_000);
      s.rig.cp.stopTransaction(1);
      await s.settle();

      const events = s.events();
      const token = { idToken: "TAG-1", type: "Local" };
      expect(events[0]!.idToken).toMatchObject(token);
      expect(events.at(-1)!.eventType).toBe("Ended");
      expect(events.at(-1)!.idToken).toMatchObject(token);
      expect(contextsOf(events.at(-1)!)).toEqual(BEGIN_AND_END);
      expect(events.some((e) => e.triggerReason === "MeterValuePeriodic")).toBe(
        true,
      );
    });
  });
}
