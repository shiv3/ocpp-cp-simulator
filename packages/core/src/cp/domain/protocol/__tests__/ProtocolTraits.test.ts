import { describe, expect, it } from "vitest";

import { idTokenMaxLength } from "../../auth/AuthorizationCacheSeed";
import {
  isOcpp2Version,
  SUPPORTED_OCPP_VERSIONS,
} from "../../types/OcppVersion";
import { PROTOCOL_TRAITS, protocolTraitsFor } from "../ProtocolTraits";

describe("ProtocolTraits", () => {
  it("has the expected value per version", () => {
    const table = SUPPORTED_OCPP_VERSIONS.map((v) => [
      v,
      PROTOCOL_TRAITS[v].transactionIdFromCsms,
      PROTOCOL_TRAITS[v].authorizeQueuedBehindCalls,
      PROTOCOL_TRAITS[v].idTokenMaxLength,
      PROTOCOL_TRAITS[v].runningTransactionHoldsConnectionTimeout,
      PROTOCOL_TRAITS[v].connectionTimeoutEndsTransaction,
    ]);
    expect(table).toEqual([
      ["OCPP-1.2", true, false, 20, true, false],
      ["OCPP-1.5", true, false, 20, true, false],
      ["OCPP-1.6J", true, false, 20, true, false],
      ["OCPP-1.6S", true, false, 20, true, false],
      ["OCPP-2.0.1", false, true, 36, false, true],
      ["OCPP-2.1", false, true, 255, false, true],
    ]);
  });

  // Pins each trait to the conditional it will replace, so that the
  // substitution PRs are equivalences.
  it.each(SUPPORTED_OCPP_VERSIONS)(
    "matches today's conditionals for %s",
    (v) => {
      const t = protocolTraitsFor(v);
      expect(t.transactionIdFromCsms).toBe(!isOcpp2Version(v));
      expect(t.authorizeQueuedBehindCalls).toBe(isOcpp2Version(v));
      expect(t.idTokenMaxLength).toBe(idTokenMaxLength(v));
      expect(t.runningTransactionHoldsConnectionTimeout).toBe(
        !isOcpp2Version(v),
      );
      expect(t.connectionTimeoutEndsTransaction).toBe(isOcpp2Version(v));
    },
  );

  it("is frozen", () => {
    expect(Object.isFrozen(PROTOCOL_TRAITS)).toBe(true);
    for (const v of SUPPORTED_OCPP_VERSIONS) {
      expect(Object.isFrozen(PROTOCOL_TRAITS[v])).toBe(true);
    }
  });

  it("resolves unknown strings like parseOcppVersion (1.6J)", () => {
    expect(protocolTraitsFor("garbage")).toBe(PROTOCOL_TRAITS["OCPP-1.6J"]);
  });
});
