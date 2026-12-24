import { describe, expect, it } from "vitest";

import {
  MODEM_COMMANDS,
  modemCommandSchema,
  modemConfigSchema,
  simCardInitSchema,
} from "../modem";

describe("simCardInitSchema", () => {
  it("accepts printable identifiers of 1-20 characters", () => {
    expect(
      simCardInitSchema.safeParse({
        iccid: "8944501234567890123",
        imsi: "001010123456789",
        operator: "Example Net",
        subscription: "active",
      }).success,
    ).toBe(true);
  });
  it.each(["", "x".repeat(21), "with space", "tab\t", "nonascii\u00E9"])(
    "refuses the identifier %j",
    (iccid) => {
      expect(simCardInitSchema.safeParse({ iccid }).success).toBe(false);
      expect(simCardInitSchema.safeParse({ imsi: iccid }).success).toBe(false);
    },
  );
  it("an operator label may contain inner spaces but must start with a printable non-space", () => {
    expect(simCardInitSchema.safeParse({ operator: "A B" }).success).toBe(true);
    expect(simCardInitSchema.safeParse({ operator: " A" }).success).toBe(false);
    expect(simCardInitSchema.safeParse({ operator: "" }).success).toBe(false);
    expect(
      simCardInitSchema.safeParse({ operator: "x".repeat(65) }).success,
    ).toBe(false);
  });
  it("subscription is active or suspended; unknown keys are refused", () => {
    expect(
      simCardInitSchema.safeParse({ subscription: "cancelled" }).success,
    ).toBe(false);
    expect(simCardInitSchema.safeParse({ pin: "1234" }).success).toBe(false);
  });
});

describe("modemConfigSchema", () => {
  it("accepts {} and an empty slot (sim null)", () => {
    expect(modemConfigSchema.safeParse({}).success).toBe(true);
    expect(modemConfigSchema.safeParse({ sim: null }).success).toBe(true);
    expect(modemConfigSchema.safeParse({ present: false }).success).toBe(true);
  });
  it("the network interface and the reporting policy come from closed lists", () => {
    for (const networkInterface of ["ethernet", "wifi", "cellular"]) {
      expect(modemConfigSchema.safeParse({ networkInterface }).success).toBe(
        true,
      );
    }
    expect(
      modemConfigSchema.safeParse({ networkInterface: "lte" }).success,
    ).toBe(false);
    for (const reporting of ["none", "iccid", "iccid-and-imsi"]) {
      expect(modemConfigSchema.safeParse({ reporting }).success).toBe(true);
    }
    expect(modemConfigSchema.safeParse({ reporting: "imsi" }).success).toBe(
      false,
    );
  });
  it("refuses unknown keys", () => {
    expect(modemConfigSchema.safeParse({ extra: 1 }).success).toBe(false);
  });
});

describe("modemCommandSchema", () => {
  it("accepts every command name for a charge point", () => {
    for (const command of MODEM_COMMANDS) {
      expect(
        modemCommandSchema.safeParse({ cpId: "CP1", command }).success,
      ).toBe(true);
    }
  });
  it("requires a non-empty cpId and a known command", () => {
    expect(
      modemCommandSchema.safeParse({ cpId: "", command: "insert_sim" }).success,
    ).toBe(false);
    expect(
      modemCommandSchema.safeParse({ command: "insert_sim" }).success,
    ).toBe(false);
    expect(
      modemCommandSchema.safeParse({ cpId: "CP1", command: "reboot" }).success,
    ).toBe(false);
  });
  it("carries the sim, interface and policy for the commands that use them", () => {
    const parsed = modemCommandSchema.safeParse({
      cpId: "CP1",
      command: "insert_sim",
      sim: { iccid: "123" },
    });
    expect(parsed.success).toBe(true);
    expect(
      modemCommandSchema.safeParse({
        cpId: "CP1",
        command: "set_network_interface",
        networkInterface: "wifi",
      }).success,
    ).toBe(true);
    expect(
      modemCommandSchema.safeParse({
        cpId: "CP1",
        command: "insert_sim",
        sim: { iccid: "bad id" },
      }).success,
    ).toBe(false);
  });
  it("command names are unique", () => {
    expect(new Set(MODEM_COMMANDS).size).toBe(MODEM_COMMANDS.length);
  });
});
