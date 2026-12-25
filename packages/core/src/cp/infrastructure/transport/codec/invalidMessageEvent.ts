import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";

/**
 * A CALL from the CSMS that fails validation is the security event
 * InvalidMessages (2.0.1 and 2.1 Part 2 Appendices "Security Events", the
 * 1.6 security whitepaper alike). It is not critical, so the station does not
 * send it (A04.FR.01) and only stores it in the security log (A04.FR.04).
 * `techInfo` names the action and the error code (at most 255 characters,
 * SecurityEventNotification `techInfo`), never the payload.
 */
export function recordInvalidMessage(
  chargePoint: Pick<ChargePoint, "clock" | "diagnostics">,
  action: string,
  errorCode: string,
): void {
  // A stand-in charge point (a test double) may have no diagnostics.
  chargePoint.diagnostics?.securityLog.record({
    timestamp: new Date(chargePoint.clock.now()).toISOString(),
    type: "InvalidMessages",
    techInfo: `${action} ${errorCode}`.slice(0, 255),
  });
}
