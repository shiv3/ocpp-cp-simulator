import { describe, expect, it } from "bun:test";
import type { SendLocalListRequest as SendLocalListRequestV201 } from "@open-ocpp-stack/ocpp-ts/model/v201";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import { startMockCsms, type MockCsms, type OcppFrame } from "./mockCsms";

const resultOf =
  (messageId: string) =>
  (frame: OcppFrame): boolean =>
    frame[0] === 3 && frame[1] === messageId;

async function bootedStation(csms: MockCsms, id: string): Promise<ChargePoint> {
  const cp = createChargePoint(
    id,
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
  cp.connect();
  const boot = await csms.waitForCall("BootNotification");
  csms.replyCallResult(boot.messageId, {
    status: "Accepted",
    currentTime: "2026-06-24T00:00:00.000Z",
    interval: 300,
  });
  await csms.waitForFrame(
    (frame) =>
      frame[0] === 2 &&
      frame[2] === "StatusNotification" &&
      (frame[3] as { evseId?: number }).evseId === 1,
  );
  return cp;
}

async function sendLocalList(
  csms: MockCsms,
  messageId: string,
  payload: SendLocalListRequestV201,
): Promise<unknown> {
  csms.send([2, messageId, "SendLocalList", payload]);
  return (await csms.waitForFrame(resultOf(messageId)))[2];
}

async function getVariable(
  csms: MockCsms,
  messageId: string,
  component: { name: string; evse?: { id: number } },
  variable: string,
): Promise<{ attributeStatus: string; attributeValue?: string }> {
  csms.send([
    2,
    messageId,
    "GetVariables",
    { getVariableData: [{ component, variable: { name: variable } }] },
  ]);
  const frame = await csms.waitForFrame(resultOf(messageId));
  return (
    frame[2] as {
      getVariableResult: { attributeStatus: string; attributeValue?: string }[];
    }
  ).getVariableResult[0];
}

const oneEntry: NonNullable<
  SendLocalListRequestV201["localAuthorizationList"]
> = [
  {
    idToken: { idToken: "TAG1", type: "ISO14443" as const },
    idTokenInfo: { status: "Accepted" as const },
  },
];

describe("OCPP 2.0.1 local list version and limits", () => {
  // D01.FR.18: versionNumber SHALL be greater than 0; 0 means "no list
  // installed" in GetLocalListVersionResponse (D02 remark), so a list
  // installed under it would be reported as absent.
  it("answers Failed to a SendLocalList with versionNumber 0 and keeps the list", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-LIST-VERSION-0");
    try {
      expect(
        await sendLocalList(csms, "full-3", {
          versionNumber: 3,
          updateType: "Full",
          localAuthorizationList: oneEntry,
        }),
      ).toEqual({ status: "Accepted" });
      expect(
        await sendLocalList(csms, "full-0", {
          versionNumber: 0,
          updateType: "Full",
        }),
      ).toEqual({ status: "Failed" });
      // D01.FR.19 still decides a Differential one.
      expect(
        await sendLocalList(csms, "diff-0", {
          versionNumber: 0,
          updateType: "Differential",
          localAuthorizationList: oneEntry,
        }),
      ).toEqual({ status: "VersionMismatch" });
      expect(cp.localAuthListManager.getVersion()).toBe(3);
      expect(cp.localAuthListManager.size()).toBe(1);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  // Part 2 2.5.4/2.5.5: with Available true, ItemsPerMessage and
  // BytesPerMessage are required; D01.FR.11 limits a request by both.
  it("publishes Available and BytesPerMessage, and enforces the byte limit", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-LIST-BYTES");
    try {
      expect(
        await getVariable(
          csms,
          "g-avail",
          { name: "LocalAuthListCtrlr" },
          "Available",
        ),
      ).toMatchObject({ attributeStatus: "Accepted", attributeValue: "true" });
      expect(
        await getVariable(
          csms,
          "g-bytes",
          { name: "LocalAuthListCtrlr" },
          "BytesPerMessage",
        ),
      ).toMatchObject({ attributeStatus: "Accepted", attributeValue: "65536" });

      cp.configuration.setRuntimeValue("BytesPerMessageSendLocalList", 100);
      expect(
        await sendLocalList(csms, "full-big", {
          versionNumber: 4,
          updateType: "Full",
          localAuthorizationList: [
            ...oneEntry,
            ...oneEntry.map((e) => ({
              ...e,
              idToken: { ...e.idToken, idToken: "TAG2" },
            })),
          ],
        }),
      ).toEqual({ status: "Failed" });
      expect(cp.localAuthListManager.getVersion()).toBe(0);
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  // D01.FR.12 and Part 2 2.5.2: the maxLimit of LocalAuthListCtrlr.Entries
  // is the most entries the list holds (LocalAuthListMaxLength).
  it("reports the maxLimit of LocalAuthListCtrlr.Entries", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-LIST-ENTRIES-MAX");
    try {
      csms.send([
        2,
        "report-1",
        "GetReport",
        {
          requestId: 7,
          componentVariable: [
            {
              component: { name: "LocalAuthListCtrlr" },
              variable: { name: "Entries" },
            },
          ],
        },
      ]);
      const report = await csms.waitForCall("NotifyReport");
      const data = (
        report.payload as {
          reportData: {
            variable: { name: string };
            variableCharacteristics: { maxLimit?: number };
          }[];
        }
      ).reportData;
      expect(data.map((d) => d.variable.name)).toEqual(["Entries"]);
      expect(data[0].variableCharacteristics.maxLimit).toBe(
        cp.configuration.localAuthListMaxLength(),
      );
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });

  // B11.FR.10: a station that resets a single EVSE SHOULD say so with
  // EVSE.AllowReset (Part 2 2.13.3).
  it("publishes EVSE.AllowReset true for every EVSE", async () => {
    const csms = startMockCsms();
    const cp = await bootedStation(csms, "CP201-ALLOW-RESET");
    try {
      expect(
        await getVariable(
          csms,
          "g-allow-reset",
          { name: "EVSE", evse: { id: 1 } },
          "AllowReset",
        ),
      ).toMatchObject({ attributeStatus: "Accepted", attributeValue: "true" });
    } finally {
      cp.disconnect();
      await csms.stop();
    }
  });
});
