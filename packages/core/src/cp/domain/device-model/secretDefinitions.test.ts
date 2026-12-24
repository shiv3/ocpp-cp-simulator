import { describe, expect, it } from "vitest";
import { isSensitiveKeyName } from "@ocpp-cp-simulator/contracts/sensitiveKeyNames";
import { ConfigurationKeys } from "../charge-point/Configuration";
import { DEVICE_MODEL as registry } from "./DeviceModelRegistry";

/** `secret` is a property of a definition; the text redactors keep their own
 *  list of names, and the two must agree so nothing a snapshot withholds is
 *  printed by a log line, and nothing a log redacts is exported. */
describe("secret definitions", () => {
  const keys = Object.values(ConfigurationKeys).flatMap((group) =>
    Object.values(group as Record<string, { name: string; secret?: boolean }>),
  );

  it("lists every secret configuration key, and each is a name the redactors know", () => {
    const secret = keys.filter((k) => k.secret).map((k) => k.name);
    expect(secret).toEqual(["AuthorizationKey"]);
    for (const name of secret) expect(isSensitiveKeyName(name)).toBe(true);
  });

  it("has no key or variable with a sensitive name that is not marked secret", () => {
    for (const k of keys) {
      if (isSensitiveKeyName(k.name)) expect(k.secret, k.name).toBe(true);
    }
    for (const v of registry.variables) {
      if (isSensitiveKeyName(v.variable)) {
        expect(v.secret, `${v.component}/${v.variable}`).toBe(true);
      }
    }
  });

  it("marks a device-model variable secret exactly when it is write-only, and shares the flag with its 1.6 key", () => {
    const secretVars = registry.variables.filter((v) => v.secret);
    expect(secretVars.map((v) => `${v.component}/${v.variable}`)).toEqual([
      "SecurityCtrlr/BasicAuthPassword",
    ]);
    for (const v of registry.variables) {
      expect(v.mutability === "WriteOnly").toBe(v.secret === true);
      const key = keys.find((k) => k.name === v.valueKey);
      if (v.secret) expect(key?.secret, v.valueKey).toBe(true);
    }
  });
});
