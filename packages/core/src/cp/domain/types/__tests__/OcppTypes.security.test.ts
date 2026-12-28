import { describe, expect, it } from "vitest";

import { OCPPAction } from "../OcppTypes";
import { requestGuards } from "../../../shared/ocppPayloads";

const actionValidatorV16 = requestGuards("1.6");

const securityActions = [
  OCPPAction.SecurityEventNotification,
  OCPPAction.SignCertificate,
  OCPPAction.CertificateSigned,
  OCPPAction.DeleteCertificate,
  OCPPAction.GetInstalledCertificateIds,
  OCPPAction.InstallCertificate,
  OCPPAction.ExtendedTriggerMessage,
  OCPPAction.SignedUpdateFirmware,
  OCPPAction.SignedFirmwareStatusNotification,
  OCPPAction.LogStatusNotification,
  OCPPAction.GetLog,
] as const;

describe("OCPPAction security extension constants", () => {
  it("use exact OCPP action names, each with a 1.6 request schema", () => {
    for (const action of securityActions) {
      expect(action).toBe(OCPPAction[action as keyof typeof OCPPAction]);
      expect(typeof actionValidatorV16[action], action).toBe("function");
    }
  });
});
