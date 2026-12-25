import { describe, expect, it } from "vitest";
import { makeChargePoint } from "./chargePointFixtures";
import { SecurityLog } from "../../security/SecurityLog";

/**
 * 2.0.1 Part 2 A04.FR.04: every security event, critical or not, is stored
 * in a security log; A01.FR.11/12: a change of the BasicAuthPassword is
 * logged there without its value. The 1.6 security whitepaper has the same
 * events. B11/B12 with A04: a reset is the critical event ResetOrReboot.
 */

const types = (cp: ReturnType<typeof makeChargePoint>) =>
  cp.diagnostics.securityLog.entries().map((e) => e.type);

describe("security log", () => {
  it("keeps the newest entries and filters by the request's window", () => {
    const log = new SecurityLog(2);
    log.record({ timestamp: "2026-01-01T00:00:00.000Z", type: "A" });
    log.record({ timestamp: "2026-01-02T00:00:00.000Z", type: "B" });
    log.record({ timestamp: "2026-01-03T00:00:00.000Z", type: "C" });
    expect(log.entries().map((e) => e.type)).toEqual(["B", "C"]);
    expect(
      log
        .entries({ oldestTimestamp: "2026-01-02T12:00:00.000Z" })
        .map((e) => e.type),
    ).toEqual(["C"]);
    expect(
      log.toJsonLines({ latestTimestamp: "2026-01-02T00:00:00.000Z" }),
    ).toBe(`{"timestamp":"2026-01-02T00:00:00.000Z","type":"B"}\n`);
  });

  it.each(["OCPP-1.6J", "OCPP-2.0.1"])(
    "%s: records an event the station raises, also while offline",
    async (ocppVersion) => {
      const cp = makeChargePoint({ ocppVersion });
      await cp.sendSecurityEventNotification("TamperDetectionActivated", "lid");
      expect(cp.diagnostics.securityLog.entries()).toEqual([
        expect.objectContaining({
          type: "TamperDetectionActivated",
          techInfo: "lid",
        }),
      ]);
    },
  );

  it.each(["OCPP-1.6J", "OCPP-2.0.1"])(
    "%s: logs a password change as ReconfigurationOfSecurityParameters, without the password",
    (ocppVersion) => {
      const cp = makeChargePoint({ ocppVersion });
      const secret = "0123456789abcdef0123";
      expect(cp.configuration.applyChange("AuthorizationKey", secret)).toBe(
        "Accepted",
      );
      const entries = cp.diagnostics.securityLog.entries();
      expect(entries.map((e) => e.type)).toEqual([
        "ReconfigurationOfSecurityParameters",
      ]);
      expect(JSON.stringify(entries)).not.toContain(secret);
    },
  );

  it("OCPP 2.x: a reset reports ResetOrReboot after the reboot (profile >= 1)", () => {
    const cp = makeChargePoint({ ocppVersion: "OCPP-2.0.1" });
    cp.configuration.applyChange("SecurityProfile", "1", {
      bypassGuard: true,
    });
    cp.boot("RemoteReset");
    expect(types(cp)).toContain("ResetOrReboot");
  });

  it("OCPP 2.x: no ResetOrReboot on security profile 0, as on 1.6 (#734)", () => {
    const cp = makeChargePoint({ ocppVersion: "OCPP-2.0.1" });
    cp.boot("RemoteReset");
    expect(types(cp)).not.toContain("ResetOrReboot");
  });
});
