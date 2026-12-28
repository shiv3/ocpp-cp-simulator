import { describe, it, expect } from "bun:test";
import { startMemoryCsms } from "./memoryCsms";
import { createChargePoint } from "../../charge-point/createChargePoint";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";

// ocpp-ts#499 review: the charge point id the simulator connects with is the
// identity the SDK's CSMS session opens with: the one `session-opened`
// reports and the one a handler reads in `context.connection.identity`. A
// URL that lost or re-encoded the id would show here as another identity.
const CASES = [
  { id: "CP-IDENTITY-16", version: "1.6", protocol: "OCPP-1.6J" },
  { id: "CP 16/é", version: "1.6", protocol: "OCPP-1.6J" },
  { id: "CP-IDENTITY-201", version: "2.0.1", protocol: "OCPP-2.0.1" },
] as const;

describe("memory CSMS station identity", () => {
  for (const { id, version, protocol } of CASES) {
    it(`reaches the SDK session as ${JSON.stringify(id)} (${version})`, async () => {
      const server = startMemoryCsms({
        version,
        answers: {
          BootNotification: {
            status: "Accepted",
            currentTime: new Date(0).toISOString(),
            interval: 300,
          },
        },
      });
      const cp = createChargePoint(
        id,
        DefaultBootNotification,
        1,
        server.url,
        null,
        null,
        null,
        {},
        [],
        protocol,
        {},
      );
      cp.events.on("error", () => undefined);
      try {
        cp.connect();
        const csms = await server.connected;
        csms.noAnswer("StatusNotification");
        await csms.waitForCall("BootNotification");
        await csms.waitForFrame(
          (f) => f.direction === "out" && f.frame.kind === "callResult",
        );

        expect(csms.openedIdentity).toBe(id);
        expect(csms.handlerIdentities[0]).toBe(id);
      } finally {
        cp.disconnect();
        server.stop();
      }
    });
  }
});
