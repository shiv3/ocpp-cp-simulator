import { describe, expect, it } from "vitest";
import type { SendLocalListRequestV201 } from "@ocpp-cp-simulator/ocpp/index";
import { handleSendLocalListAckV201 } from "../csmsAcksV201";
import type { V201InboundContext } from "../inboundRegistryV201";
import { AuthorizationCache } from "../../../../domain/auth/AuthorizationCache";
import { LocalAuthListManager } from "../../../../domain/auth/LocalAuthList";
import { StationAuthorization } from "../../../../domain/auth/StationAuthorization";
import { Logger } from "../../../../shared/Logger";

// OCPP 2.0.1 Part 2 D01 (Send Local Authorization List) and C14 (online
// authorization through the Local Authorization List), driven through the
// 2.0.1 SendLocalList handler with a real LocalAuthListManager.

const NOW = Date.parse("2026-12-24T12:00:00Z");

type Item = NonNullable<
  SendLocalListRequestV201["localAuthorizationList"]
>[number];

function item(idToken: string, info?: Item["idTokenInfo"]): Item {
  return {
    idToken: { idToken, type: "ISO14443" },
    ...(info ? { idTokenInfo: info } : {}),
  };
}

function build(itemsPerMessage = 100) {
  const manager = new LocalAuthListManager(new Logger());
  const ctx = {
    chargePoint: {
      configuration: {
        localAuthListEnabled: () => true,
        localAuthListMaxLength: () => 1000,
        // LocalAuthListCtrlr.ItemsPerMessage maps onto this key.
        sendLocalListMaxLength: () => itemsPerMessage,
      },
      localAuthListManager: manager,
    },
  } as unknown as V201InboundContext;
  const send = (req: SendLocalListRequestV201): string =>
    (handleSendLocalListAckV201(req, ctx).response as { status: string })
      .status;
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
      // LocalAuthListCtrlr.SupportsExpiryDateTime = true
      localListChecksExpiry: true,
    }),
    now: () => NOW,
    idTokenMaxLength: 36,
  });
  return { manager, send, auth };
}

const accepted = { status: "Accepted" } as const;

describe("2.0.1 SendLocalList (D01)", () => {
  it("a Full update with a list replaces the list and takes the version (D01.FR.15)", () => {
    const { manager, send } = build();
    expect(
      send({
        versionNumber: 1,
        updateType: "Full",
        localAuthorizationList: [item("OLD", accepted)],
      }),
    ).toBe("Accepted");
    expect(
      send({
        versionNumber: 7,
        updateType: "Full",
        localAuthorizationList: [item("A", accepted), item("B", accepted)],
      }),
    ).toBe("Accepted");
    expect(manager.getVersion()).toBe(7);
    expect(manager.size()).toBe(2);
    expect(manager.getEntry("OLD")).toBeUndefined();
    expect(manager.getEntry("A")?.status).toBe("Accepted");
  });

  it("a Full update without a list empties it and still takes the version (D01.FR.04)", () => {
    const { manager, send } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("A", accepted)],
    });
    expect(send({ versionNumber: 2, updateType: "Full" })).toBe("Accepted");
    expect(manager.size()).toBe(0);
    expect(manager.getVersion()).toBe(2);
  });

  it("a Differential update without or with an empty list changes no entry but takes the version (D01.FR.05)", () => {
    const { manager, send } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("A", accepted)],
    });
    expect(send({ versionNumber: 2, updateType: "Differential" })).toBe(
      "Accepted",
    );
    expect(
      send({
        versionNumber: 3,
        updateType: "Differential",
        // An empty list is what D01.FR.05 is about; the type wants one item.
        localAuthorizationList:
          [] as unknown as SendLocalListRequestV201["localAuthorizationList"],
      }),
    ).toBe("Accepted");
    expect(manager.size()).toBe(1);
    expect(manager.getEntry("A")?.status).toBe("Accepted");
    expect(manager.getVersion()).toBe(3);
  });

  it("Differential elements with idTokenInfo are added or updated (D01.FR.16)", () => {
    const { manager, send } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("A", accepted)],
    });
    expect(
      send({
        versionNumber: 2,
        updateType: "Differential",
        localAuthorizationList: [
          item("A", { status: "Blocked" }),
          item("B", accepted),
        ],
      }),
    ).toBe("Accepted");
    expect(manager.getEntry("A")?.status).toBe("Blocked");
    expect(manager.getEntry("B")?.status).toBe("Accepted");
    expect(manager.getVersion()).toBe(2);
  });

  it("Differential elements without idTokenInfo are removed (D01.FR.17)", () => {
    const { manager, send } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("A", accepted), item("B", accepted)],
    });
    expect(
      send({
        versionNumber: 2,
        updateType: "Differential",
        localAuthorizationList: [item("A")],
      }),
    ).toBe("Accepted");
    expect(manager.getEntry("A")).toBeUndefined();
    expect(manager.getEntry("B")?.status).toBe("Accepted");
    expect(manager.getVersion()).toBe(2);
  });

  it.each([5, 4])(
    "a Differential update with version %i against list version 5 is refused with VersionMismatch (D01.FR.19)",
    (version) => {
      const { manager, send } = build();
      send({
        versionNumber: 5,
        updateType: "Full",
        localAuthorizationList: [item("A", accepted)],
      });
      expect(
        send({
          versionNumber: version,
          updateType: "Differential",
          localAuthorizationList: [item("B", accepted), item("A")],
        }),
      ).toBe("VersionMismatch");
      expect(manager.getVersion()).toBe(5);
      expect(manager.getEntry("A")?.status).toBe("Accepted");
      expect(manager.getEntry("B")).toBeUndefined();
    },
  );

  it("a request with more elements than ItemsPerMessage is not accepted and changes nothing (D01.FR.11)", () => {
    const { manager, send } = build(2);
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("A", accepted)],
    });
    const three: SendLocalListRequestV201["localAuthorizationList"] = [
      item("X", accepted),
      item("Y", accepted),
      item("Z", accepted),
    ];
    for (const updateType of ["Full", "Differential"] as const) {
      expect(
        send({ versionNumber: 9, updateType, localAuthorizationList: three }),
      ).not.toBe("Accepted");
    }
    expect(manager.getVersion()).toBe(1);
    expect(manager.size()).toBe(1);
    expect(manager.getEntry("X")).toBeUndefined();
  });
});

describe("2.0.1 local list entries in the authorization decision (C14)", () => {
  it("an entry with a status other than Accepted (NoCredit) is sent to the CSMS, not started locally (C14.FR.03)", () => {
    const { send, auth } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [item("POOR", { status: "NoCredit" })],
    });
    expect(auth.decide("POOR", true).kind).toBe("askCsms");
  });

  it("an Accepted entry whose cacheExpiryDateTime has not passed starts without Authorize (C14.FR.04)", () => {
    const { send, auth } = build();
    send({
      versionNumber: 1,
      updateType: "Full",
      localAuthorizationList: [
        item("FRESH", {
          status: "Accepted",
          cacheExpiryDateTime: "2026-12-25T00:00:00.000Z",
        }),
      ],
    });
    expect(auth.decide("FRESH", true)).toEqual({
      kind: "accept",
      source: "localList",
    });
  });

  // Product defect TT-D1 (findings/t-top20-bugs.md): the 2.0.1 handler keeps
  // only idTokenInfo.status, so cacheExpiryDateTime never reaches the list
  // and an expired entry is still started locally.
  it.fails(
    "an Accepted entry whose cacheExpiryDateTime has passed is sent to the CSMS (C14.FR.05)",
    () => {
      const { send, auth } = build();
      send({
        versionNumber: 1,
        updateType: "Full",
        localAuthorizationList: [
          item("STALE", {
            status: "Accepted",
            cacheExpiryDateTime: "2026-12-24T11:00:00.000Z",
          }),
        ],
      });
      expect(auth.decide("STALE", true).kind).toBe("askCsms");
    },
  );
});
