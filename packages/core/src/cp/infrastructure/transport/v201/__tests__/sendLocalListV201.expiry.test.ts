import { describe, expect, it } from "vitest";
import type { SendLocalListRequestV201 } from "@ocpp-cp-simulator/ocpp/index";
import { handleSendLocalListAckV201 } from "../csmsAcksV201";
import type { V201InboundContext } from "../inboundRegistryV201";
import { AuthorizationCache } from "../../../../domain/auth/AuthorizationCache";
import { LocalAuthListManager } from "../../../../domain/auth/LocalAuthList";
import { StationAuthorization } from "../../../../domain/auth/StationAuthorization";
import { Logger } from "../../../../shared/Logger";

// OCPP 2.0.1 Part 2 C14.FR.05: with LocalAuthListCtrlr.SupportsExpiryDateTime
// true, an Accepted local-list entry whose cacheExpiryDateTime has passed
// is not started locally; the station sends an AuthorizeRequest. The 2.0.1
// SendLocalList handler kept only idTokenInfo.status, so the expiry (and the
// groupIdToken) never reached the list.

const NOW = Date.parse("2026-12-24T12:00:00Z");

type Item = NonNullable<
  SendLocalListRequestV201["localAuthorizationList"]
>[number];

function build() {
  const manager = new LocalAuthListManager(new Logger());
  const ctx = {
    chargePoint: {
      configuration: {
        localAuthListEnabled: () => true,
        localAuthListMaxLength: () => 1000,
        sendLocalListMaxLength: () => 100,
      },
      localAuthListManager: manager,
    },
  } as unknown as V201InboundContext;
  const send = (items: Item[]): void => {
    handleSendLocalListAckV201(
      { versionNumber: 1, updateType: "Full", localAuthorizationList: items },
      ctx,
    );
  };
  const auth = new StationAuthorization({
    cache: new AuthorizationCache(null, { now: () => NOW }),
    localList: manager,
    policy: () => ({
      cacheEnabled: false,
      localListEnabled: true,
      localPreAuthorize: true,
      localAuthorizeOffline: true,
      allowOfflineTxForUnknownId: false,
      cacheLifetimeSeconds: null,
      localListChecksExpiry: true,
    }),
    now: () => NOW,
    idTokenMaxLength: 36,
  });
  return { manager, send, auth };
}

const token = (idToken: string) => ({ idToken, type: "ISO14443" }) as const;

describe("2.0.1 SendLocalList keeps cacheExpiryDateTime and groupIdToken", () => {
  it("an Accepted entry past its cacheExpiryDateTime asks the CSMS (C14.FR.05)", () => {
    const { send, auth } = build();
    send([
      {
        idToken: token("STALE"),
        idTokenInfo: {
          status: "Accepted",
          cacheExpiryDateTime: "2026-12-24T11:00:00.000Z",
        },
      },
    ]);
    expect(auth.decide("STALE", true).kind).toBe("askCsms");
  });

  it("an Accepted entry before its cacheExpiryDateTime still starts locally", () => {
    const { send, auth } = build();
    send([
      {
        idToken: token("FRESH"),
        idTokenInfo: {
          status: "Accepted",
          cacheExpiryDateTime: "2026-12-24T13:00:00.000Z",
        },
      },
    ]);
    expect(auth.decide("FRESH", true).kind).toBe("accept");
  });

  it("stores the expiry and the group on the entry", () => {
    const { send, manager } = build();
    send([
      {
        idToken: token("MEMBER"),
        idTokenInfo: {
          status: "Accepted",
          cacheExpiryDateTime: "2026-12-25T00:00:00.000Z",
          groupIdToken: token("GROUP"),
        },
      },
      { idToken: token("PLAIN"), idTokenInfo: { status: "Accepted" } },
    ]);
    expect(manager.getEntry("MEMBER")).toEqual({
      status: "Accepted",
      expiryDate: "2026-12-25T00:00:00.000Z",
      parentIdTag: "GROUP",
    });
    expect(manager.getEntry("PLAIN")).toEqual({ status: "Accepted" });
  });
});
