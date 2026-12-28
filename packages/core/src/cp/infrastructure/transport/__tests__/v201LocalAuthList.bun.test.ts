import { describe, expect, it } from "bun:test";
import type { SendLocalListRequest as SendLocalListRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";

function callResultFrame(messageId: string): (frame: OcppFrame) => boolean {
  return (frame) => frame[0] === 3 && frame[1] === messageId;
}

function statusNotificationFrame(
  evseId: number,
  connectorId: number,
): (frame: OcppFrame) => boolean {
  return (frame) =>
    frame[0] === 2 &&
    frame[2] === "StatusNotification" &&
    (frame[3] as { evseId?: number }).evseId === evseId &&
    (frame[3] as { connectorId?: number }).connectorId === connectorId &&
    (frame[3] as { connectorStatus?: string }).connectorStatus === "Available";
}

async function bootAccepted(csms: MockCsms): Promise<void> {
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-06-24T00:00:00.000Z",
    interval: 300,
  });

  await csms.waitForFrame(statusNotificationFrame(1, 1));
}

function sendGetLocalListVersion(
  csms: MockCsms,
  messageId: string,
): Promise<OcppFrame> {
  csms.send([2, messageId, "GetLocalListVersion", {}]);
  return csms.waitForFrame(callResultFrame(messageId));
}

function sendLocalList(
  csms: MockCsms,
  messageId: string,
  payload: SendLocalListRequestV201,
): Promise<OcppFrame> {
  csms.send([2, messageId, "SendLocalList", payload]);
  return csms.waitForFrame(callResultFrame(messageId));
}

describe("OCPP 2.0.1 local authorization list", () => {
  it("reports and updates the local list version through CSMS calls", async () => {
    const csms = startMockCsms();
    const cp = createChargePoint(
      "CP201-LOCAL-AUTH-LIST",
      DefaultBootNotification,
      1,
      csms.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-2.0.1",
      {},
    );
    cp.events.on("error", () => undefined);

    try {
      cp.connect();
      await bootAccepted(csms);

      await expect(
        sendGetLocalListVersion(csms, "local-list-version-1"),
      ).resolves.toEqual([
        3,
        "local-list-version-1",
        {
          versionNumber: 0,
        },
      ]);

      await expect(
        sendLocalList(csms, "send-local-list-full-1", {
          versionNumber: 5,
          updateType: "Full",
          localAuthorizationList: [
            {
              idToken: {
                idToken: "TAG1",
                type: "ISO14443",
              },
              idTokenInfo: {
                status: "Accepted",
              },
            },
          ],
        }),
      ).resolves.toEqual([
        3,
        "send-local-list-full-1",
        {
          status: "Accepted",
        },
      ]);

      await expect(
        sendGetLocalListVersion(csms, "local-list-version-2"),
      ).resolves.toEqual([
        3,
        "local-list-version-2",
        {
          versionNumber: 5,
        },
      ]);

      await expect(
        sendLocalList(csms, "send-local-list-diff-stale", {
          versionNumber: 3,
          updateType: "Differential",
          localAuthorizationList: [
            {
              idToken: {
                idToken: "TAG2",
                type: "ISO14443",
              },
              idTokenInfo: {
                status: "Accepted",
              },
            },
          ],
        }),
      ).resolves.toEqual([
        3,
        "send-local-list-diff-stale",
        {
          status: "VersionMismatch",
        },
      ]);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  // D01.FR.15/16: the list keeps what each entry says. C13.FR.05/06 (with
  // LocalAuthListCtrlr.SupportsExpiryDateTime true): an entry past its
  // cacheExpiryDateTime does not authorize offline. H03.FR.04/07: the
  // groupIdToken is the group a reservation is matched by.
  it("keeps cacheExpiryDateTime, groupIdToken and the status of an entry", async () => {
    const csms = startMockCsms();
    const cp = createChargePoint(
      "CP201-LOCAL-AUTH-LIST-DATA",
      DefaultBootNotification,
      1,
      csms.url,
      null,
      null,
      null,
      {},
      [],
      "OCPP-2.0.1",
      {},
    );
    cp.events.on("error", () => undefined);

    try {
      cp.connect();
      await bootAccepted(csms);

      await expect(
        sendLocalList(csms, "send-local-list-data", {
          versionNumber: 2,
          updateType: "Full",
          localAuthorizationList: [
            {
              idToken: { idToken: "OLD", type: "ISO14443" },
              idTokenInfo: {
                status: "Accepted",
                cacheExpiryDateTime: "2000-01-01T00:00:00.000Z",
                groupIdToken: { idToken: "FLEET", type: "Central" },
              },
            },
            {
              idToken: { idToken: "POOR", type: "ISO14443" },
              idTokenInfo: { status: "NoCredit" },
            },
          ],
        }),
      ).resolves.toEqual([3, "send-local-list-data", { status: "Accepted" }]);

      expect(cp.localAuthListManager.getEntry("OLD")).toEqual({
        status: "Accepted",
        expiryDate: "2000-01-01T00:00:00.000Z",
        parentIdTag: "FLEET",
      });
      expect(cp.localAuthListManager.getEntry("POOR")).toEqual({
        status: "NoCredit",
      });
      expect(cp.knownParentIdOf("OLD")).toBe("FLEET");
      expect(cp.authorization.decideOffline("OLD")).toEqual({
        kind: "reject",
        source: "localList",
        status: "Expired",
      });
      expect(cp.authorization.decideOffline("POOR")).toEqual({
        kind: "reject",
        source: "localList",
        status: "NoCredit",
      });

      // The station checks the expiry, so it says so (Part 2 2.5.8).
      csms.send([
        2,
        "get-supports-expiry",
        "GetVariables",
        {
          getVariableData: [
            {
              component: { name: "LocalAuthListCtrlr" },
              variable: { name: "SupportsExpiryDateTime" },
            },
          ],
        },
      ]);
      const frame = await csms.waitForFrame(
        callResultFrame("get-supports-expiry"),
      );
      expect(
        (
          frame[2] as {
            getVariableResult: {
              attributeStatus: string;
              attributeValue?: string;
            }[];
          }
        ).getVariableResult[0],
      ).toMatchObject({ attributeStatus: "Accepted", attributeValue: "true" });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
