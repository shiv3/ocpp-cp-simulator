import { describe, expect, it } from "vitest";
import type { SimulatorConfigInput } from "@ocpp-cp-simulator/contracts/index";
import {
  getConfigBasicAuthPassword,
  mergeWriteOnlyConfigSecrets,
} from "./configPort";

function input(
  extra: Partial<SimulatorConfigInput> = {},
): SimulatorConfigInput {
  return {
    wsURL: "ws://localhost:9000/",
    ChargePointID: "CP-1",
    connectorNumber: 1,
    tagID: "TAG",
    ocppVersion: "OCPP-1.6J",
    basicAuthSettings: { enabled: true, username: "u" },
    autoMeterValueSetting: { enabled: false, interval: 30, value: 10 },
    Experimental: null,
    BootNotification: null,
    ...extra,
  };
}

const withPassword = (password: unknown) =>
  input({
    basicAuthSettings: { enabled: true, username: "u", password },
  } as never);

describe("getConfigBasicAuthPassword", () => {
  it("a missing config has an empty password", () => {
    expect(getConfigBasicAuthPassword(null)).toBe("");
  });
  it("returns a string password", () => {
    expect(getConfigBasicAuthPassword(withPassword("pw"))).toBe("pw");
  });
  it("anything but a string is an empty password", () => {
    expect(getConfigBasicAuthPassword(withPassword(undefined))).toBe("");
    expect(getConfigBasicAuthPassword(withPassword(null))).toBe("");
    expect(getConfigBasicAuthPassword(withPassword(12))).toBe("");
  });
});

describe("mergeWriteOnlyConfigSecrets", () => {
  it("a null next is null, whatever was stored", () => {
    expect(mergeWriteOnlyConfigSecrets(null, null)).toBeNull();
    expect(
      mergeWriteOnlyConfigSecrets(null, {
        basicAuthSettings: { password: "x" },
      }),
    ).toBeNull();
  });

  it("a supplied password wins over the stored one", () => {
    const merged = mergeWriteOnlyConfigSecrets(withPassword("new"), {
      basicAuthSettings: { password: "old" },
    });
    expect(merged?.basicAuthSettings.password).toBe("new");
  });

  it("an absent or empty password keeps the stored one", () => {
    for (const next of [withPassword(undefined), withPassword("")]) {
      const merged = mergeWriteOnlyConfigSecrets(next, {
        basicAuthSettings: { password: "old" },
      });
      expect(merged?.basicAuthSettings.password).toBe("old");
    }
  });

  it("with nothing stored, the password is empty", () => {
    expect(
      mergeWriteOnlyConfigSecrets(withPassword(undefined), null)
        ?.basicAuthSettings.password,
    ).toBe("");
    expect(
      mergeWriteOnlyConfigSecrets(withPassword(undefined), {
        basicAuthSettings: { password: null },
      })?.basicAuthSettings.password,
    ).toBe("");
  });

  it("copies the plain fields and the auto meter setting", () => {
    const merged = mergeWriteOnlyConfigSecrets(input(), null)!;
    expect(merged).toMatchObject({
      wsURL: "ws://localhost:9000/",
      ChargePointID: "CP-1",
      connectorNumber: 1,
      tagID: "TAG",
      ocppVersion: "OCPP-1.6J",
      basicAuthSettings: { enabled: true, username: "u", password: "" },
      autoMeterValueSetting: { enabled: false, interval: 30, value: 10 },
      Experimental: null,
      BootNotification: null,
    });
  });

  it("Experimental is copied, not shared", () => {
    const next = input({
      Experimental: {
        ChargePointIDs: [{ ChargePointID: "A", ConnectorNumber: 2 }],
        TagIDs: ["t1", "t2"],
      },
    });
    const merged = mergeWriteOnlyConfigSecrets(next, null)!;
    expect(merged.Experimental).toEqual(next.Experimental);
    expect(merged.Experimental?.TagIDs).not.toBe(next.Experimental?.TagIDs);
    expect(merged.Experimental?.ChargePointIDs[0]).not.toBe(
      next.Experimental?.ChargePointIDs[0],
    );
  });

  it("BootNotification is copied, not shared", () => {
    const boot = { chargePointVendor: "V", chargePointModel: "M" };
    const next = input({ BootNotification: boot as never });
    const merged = mergeWriteOnlyConfigSecrets(next, null)!;
    expect(merged.BootNotification).toEqual(boot);
    expect(merged.BootNotification).not.toBe(boot);
  });

  it("drops an unknown key of next", () => {
    const next = { ...input(), secretExtra: "x" } as never;
    expect(mergeWriteOnlyConfigSecrets(next, null)).not.toHaveProperty(
      "secretExtra",
    );
  });
});
