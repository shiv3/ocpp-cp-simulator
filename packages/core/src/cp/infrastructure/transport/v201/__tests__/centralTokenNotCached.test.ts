import { describe, expect, it } from "vitest";
import { createChargePoint } from "../../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../../domain/types/OcppTypes";
import { recordIdTokenInfo } from "../authorizationCacheV201";

// OCPP 2.0.1 Part 2 C03.FR.02 (and C05.FR.02): idTokenInfo for an IdToken of
// type Central, received in any message, SHALL NOT be stored in the
// Authorization Cache.

function stationWithCache() {
  const cp = createChargePoint(
    "CP201-C03",
    DefaultBootNotification,
    1,
    "ws://localhost:8080",
    null,
    null,
    null,
    {},
    [],
    "OCPP-2.0.1",
    {},
  );
  cp.configuration.applyChange("AuthorizationCacheEnabled", "true");
  return cp;
}

describe("C03.FR.02: no Authorization Cache entry for a Central token", () => {
  it("does not cache the verdict for a Central token", () => {
    const cp = stationWithCache();
    recordIdTokenInfo(
      cp,
      { idToken: "PAYMENT-1", type: "Central" },
      { status: "Accepted", groupIdToken: { idToken: "G1", type: "Central" } },
    );
    expect(cp.authorization.cache.get("PAYMENT-1")).toBeUndefined();
    // The group the CSMS named is still known (reservations, master pass).
    expect(cp.knownParentIdOf("PAYMENT-1")).toBe("G1");
  });

  it("still caches the verdict for another token type", () => {
    const cp = stationWithCache();
    recordIdTokenInfo(
      cp,
      { idToken: "CARD-1", type: "ISO14443" },
      { status: "Accepted" },
    );
    expect(cp.authorization.cache.get("CARD-1")?.status).toBe("Accepted");
  });
});
