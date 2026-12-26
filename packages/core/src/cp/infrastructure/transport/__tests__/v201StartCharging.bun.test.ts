import { describe, expect, it } from "bun:test";
import { startMockCsms } from "./mockCsms";
import {
  answerEverythingElse,
  bootedChargePoint,
  callOf,
} from "./stationHarness";
import { OCPPStatus } from "../../../domain/types/OcppTypes";

/**
 * An OCPP 2.x transaction that starts with the cable in and an EV asking for
 * energy delivers power: the Started event already says `chargingState:
 * Charging`. The connector stays in Preparing (no frame moves), which used to
 * read as "no energy offer" and made every periodic sample of the session 0 W;
 * the offer follows the transaction (authorised, cable in, EV ready,
 * chargingState Charging, nothing suspended). (1.6 moves to Charging on StartTransaction.conf, §4.9
 * C1; 2.x has no such conf-driven move.)
 */
async function station(id: string) {
  const csms = startMockCsms();
  const cp = await bootedChargePoint(csms, id, "OCPP-2.0.1");
  cp.configuration.applyChange("AuthorizeBeforeLocalStart", "false");
  const stopAnswering = answerEverythingElse(csms, []);
  const done = async () => {
    stopAnswering();
    cp.disconnect();
    await csms.stop();
  };
  return { csms, cp, done };
}

describe("a 2.x transaction delivers power (cable in, EV ready)", () => {
  it("a scenario-style local start reports power, not 0 W", async () => {
    const { csms, cp, done } = await station("CP201-START-CHARGING");
    try {
      cp.evPlugIn(1);
      await cp.startTransaction("TAG-1", 1);
      await csms.waitForFrame(callOf("TransactionEvent"));
      const connector = cp.getConnector(1)!;
      // No frame and no status changes (a default wire change needs a
      // decision): the energy offer follows the transaction.
      expect(connector.status).toBe(OCPPStatus.Preparing);
      expect(connector.operatingPoint().acceptedW).toBeGreaterThan(0);
    } finally {
      await done();
    }
  });

  it("no energy before the id token is accepted, nor after the authorisation ended", async () => {
    const { csms, cp, done } = await station("CP201-START-UNAUTH");
    try {
      cp.evPlugIn(1);
      await cp.startTransaction("TAG-4", 1);
      await csms.waitForFrame(callOf("TransactionEvent"));
      const connector = cp.getConnector(1)!;
      const tx = connector.transaction!;
      tx.awaitingAuthorization = true;
      expect(connector.operatingPoint().acceptedW).toBe(0);
      tx.awaitingAuthorization = false;
      tx.authorizationEnded = true;
      expect(connector.operatingPoint().acceptedW).toBe(0);
    } finally {
      await done();
    }
  });

  it("an EV that is not ready starts SuspendedEV, not Charging", async () => {
    const { cp, done } = await station("CP201-START-NOTREADY");
    try {
      cp.evPlugIn(1);
      cp.evSetReady(1, false);
      await cp.startTransaction("TAG-2", 1);
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.SuspendedEV);
    } finally {
      await done();
    }
  });

  it("an idToken-first start without a cable waits in Preparing until the plug-in", async () => {
    const { cp, done } = await station("CP201-START-NOCABLE");
    try {
      await cp.startTransaction("TAG-3", 1);
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Preparing);
      cp.evPlugIn(1);
      expect(cp.getConnector(1)!.status).toBe(OCPPStatus.Charging);
    } finally {
      await done();
    }
  });
});
