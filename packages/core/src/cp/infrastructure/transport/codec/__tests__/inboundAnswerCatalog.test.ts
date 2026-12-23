import { describe, expect, it } from "vitest";

import { buildV16CallHandlerRegistry } from "../../handlers/buildV16CallHandlerRegistry";
import type { OCPPAction } from "../../../../domain/types/OcppTypes";
import { buildV201InboundRegistry } from "../../v201/inboundRegistryV201";
import { buildV21InboundRegistry } from "../../v21/inboundRegistryV21";
import { getInboundAnswerCatalog } from "../inboundAnswerCatalog";

const JSON_VERSIONS = [
  {
    version: "OCPP-1.6J",
    isInbound: (action: string) =>
      buildV16CallHandlerRegistry().hasCallHandler(action as OCPPAction),
  },
  {
    version: "OCPP-2.0.1",
    isInbound: (action: string) => buildV201InboundRegistry().has(action),
  },
  {
    version: "OCPP-2.1",
    isInbound: (action: string) => buildV21InboundRegistry().has(action),
  },
] as const;

describe("getInboundAnswerCatalog", () => {
  it.each(["OCPP-1.2", "OCPP-1.5", "OCPP-1.6S"])(
    "has no catalog for the SOAP version %s",
    (version) => {
      expect(getInboundAnswerCatalog(version)).toBeNull();
    },
  );

  describe.each(JSON_VERSIONS)("$version", ({ version, isInbound }) => {
    const catalog = getInboundAnswerCatalog(version)!;

    it("lists exactly the actions the station answers", () => {
      expect(catalog.actions.length).toBeGreaterThan(10);
      for (const action of catalog.actions) {
        // DataTransfer goes both ways; 1.6 answers it outside the registry.
        if (action === "DataTransfer") continue;
        expect(isInbound(action), action).toBe(true);
      }
      expect(catalog.actions).toContain("DataTransfer");
      expect(catalog.actions).not.toContain("Heartbeat");
      expect([...catalog.actions]).toEqual([...catalog.actions].sort());
    });

    it("has a response schema and an object default for every action", () => {
      for (const action of catalog.actions) {
        expect(catalog.responseSchema(action), action).toEqual(
          expect.objectContaining({ type: "object" }),
        );
        expect(typeof catalog.defaultAnswer(action), action).toBe("object");
      }
      expect(catalog.responseSchema("Heartbeat")).toBeNull();
    });

    it("reads the status values of a { status } response", () => {
      expect(catalog.statuses("Reset")).toEqual(
        expect.arrayContaining(["Accepted", "Rejected"]),
      );
      expect(catalog.statuses("GetLocalListVersion")).toEqual([]);
    });
  });

  it("uses each version's spelling of remote start", () => {
    expect(getInboundAnswerCatalog("OCPP-1.6J")!.actions).toContain(
      "RemoteStartTransaction",
    );
    expect(getInboundAnswerCatalog("OCPP-2.0.1")!.actions).toContain(
      "RequestStartTransaction",
    );
    expect(
      getInboundAnswerCatalog("OCPP-1.6J")!.defaultAnswer(
        "RemoteStartTransaction",
      ),
    ).toEqual({ status: "Accepted" });
  });
});
