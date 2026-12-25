import { describe, it, expect } from "bun:test";
import { startMockCsms } from "./mockCsms";
import { bootedChargePoint } from "./stationHarness";

// 2.0.1 Part 2 Appendices "Security Events" InvalidMessages (1.6 security
// whitepaper alike): a CALL that fails validation is answered with a CALLERROR
// and is a security event. It is not critical, so it is not sent
// (A04.FR.01), only stored in the security log (A04.FR.04).
for (const version of ["OCPP-1.6J", "OCPP-2.0.1"]) {
  describe(`${version} InvalidMessages in the security log`, () => {
    it("logs a schema-invalid CALL and sends no SecurityEventNotification", async () => {
      const csms = startMockCsms();
      const cp = await bootedChargePoint(csms, "CP-INVALID-MSG", version);
      try {
        if (version === "OCPP-1.6J") cp.setInboundValidation("enforce");
        csms.send([2, "v-1", "ChangeAvailability", { nope: 5 }]);
        await csms.waitForFrame((f) => f[0] === 4 && f[1] === "v-1");
        const entries = cp.diagnostics.securityLog.entries();
        expect(entries).toEqual([
          expect.objectContaining({ type: "InvalidMessages" }),
        ]);
        expect(entries[0]!.techInfo).toContain("ChangeAvailability");
        expect(
          csms.received.some(
            (f) => f[0] === 2 && f[2] === "SecurityEventNotification",
          ),
        ).toBe(false);
      } finally {
        cp.disconnect();
        await csms.stop();
      }
    });
  });
}
