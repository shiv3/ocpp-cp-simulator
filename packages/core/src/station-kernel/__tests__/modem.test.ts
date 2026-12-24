import { describe, expect, it } from "vitest";
import {
  initialModem,
  insertSim,
  readModemState,
  removeSim,
  replaceSim,
  selectInterface,
  selectReporting,
  setSubscription,
  type ModemChanged,
  type ModemState,
} from "../modem";

function ok<T extends object>(r: T | { error: string }): T {
  if ("error" in r) throw new Error(JSON.stringify(r));
  return r;
}

const empty = (): ModemState => ok(initialModem("cp", {})) as ModemState;

describe("modem slice", () => {
  it("starts from the configuration, with a numbered card", () => {
    const s = ok(
      initialModem("cp", { sim: { iccid: "8900", operator: "Op" } }),
    ) as ModemState;
    expect(s).toMatchObject({ present: true, networkInterface: "ethernet" });
    expect(s.sim).toEqual({
      simId: "cp-sim-1",
      iccid: "8900",
      operator: "Op",
      subscription: "active",
    });
    expect(s.seq).toBe(1);
  });

  it("refuses a bad configuration and a card without a modem", () => {
    expect(
      initialModem("cp", { networkInterface: "x" as never }),
    ).toMatchObject({ error: "invalid_sim" });
    expect(initialModem("cp", { present: false, sim: {} })).toMatchObject({
      error: "invalid_sim",
    });
  });

  it("inserts, replaces, suspends, activates and removes a card", () => {
    const a = ok(insertSim(empty(), "cp", { iccid: "1" })) as ModemChanged;
    expect(insertSim(a.next, "cp", {})).toMatchObject({
      error: "slot_occupied",
    });
    const b = ok(replaceSim(a.next, "cp", { iccid: "2" })) as ModemChanged;
    expect(b.previous?.simId).toBe("cp-sim-1");
    expect(b.sim.simId).toBe("cp-sim-2");
    const c = ok(setSubscription(b.next, "suspended")) as ModemChanged;
    expect(setSubscription(c.next, "suspended")).toMatchObject({
      error: "already_suspended",
    });
    const d = ok(setSubscription(c.next, "active")) as ModemChanged;
    expect(setSubscription(d.next, "active")).toMatchObject({
      error: "already_active",
    });
    const e = ok(removeSim(d.next)) as ModemChanged;
    expect(e.next.sim).toBeNull();
    expect(removeSim(e.next)).toMatchObject({ error: "slot_empty" });
    expect(e.next.seq).toBe(2);
  });

  it("refuses commands without a modem and does not change its input", () => {
    const none = ok(initialModem("cp", { present: false })) as ModemState;
    expect(insertSim(none, "cp", {})).toMatchObject({ error: "modem_absent" });
    const s = empty();
    const copy = JSON.stringify(s);
    insertSim(s, "cp", { iccid: "1" });
    expect(JSON.stringify(s)).toBe(copy);
  });

  it("keeps the same state when the selection does not change", () => {
    const s = empty();
    expect(selectInterface(s, "ethernet")).toBe(s);
    expect(selectReporting(s, "iccid-and-imsi")).toBe(s);
    expect(selectInterface(s, "wifi")).toMatchObject({
      networkInterface: "wifi",
    });
    expect(selectInterface(s, "x" as never)).toMatchObject({
      error: "invalid_network_interface",
    });
    expect(selectReporting(s, "x" as never)).toMatchObject({
      error: "invalid_reporting_policy",
    });
  });

  it("round trips through JSON and reads a stored document back", () => {
    const s = ok(insertSim(empty(), "cp", { iccid: "1" })) as ModemChanged;
    expect(readModemState(JSON.parse(JSON.stringify(s.next)))).toEqual(s.next);
    expect(readModemState({ present: true })).toBeNull();
    expect(readModemState(null)).toBeNull();
    expect(
      readModemState({ present: true, networkInterface: "wifi", seq: 0 })
        ?.reporting,
    ).toBe("iccid-and-imsi");
  });
});
