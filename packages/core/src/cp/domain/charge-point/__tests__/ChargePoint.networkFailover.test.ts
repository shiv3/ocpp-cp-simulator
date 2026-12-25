import { describe, expect, it, vi } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import { DEVICE_MODEL } from "../../device-model/DeviceModelRegistry";
import type { OCPPWebSocket } from "../../../infrastructure/transport/OCPPWebSocket";
import type { NetworkConnectionProfile } from "../../security/networkProfiles";
import { networkPriorityProblem } from "../../security/networkProfileFailover";
import { handleSetVariablesV201 } from "../../../infrastructure/transport/v201/setVariablesV201";

// #1155: SetNetworkProfile (B09) stores profiles; NetworkConfigurationPriority
// and NetworkProfileConnectionAttempts decide which one the next connect and
// each retry use (B10).

const socketOf = (cp: ChargePoint): OCPPWebSocket =>
  cp["_webSocket"] as OCPPWebSocket;

function build(version = "OCPP-2.0.1", failover = true): ChargePoint {
  return createChargePoint(
    "cp-1155",
    DefaultBootNotification,
    1,
    "ws://own.example:8080",
    null,
    null,
    null,
    {},
    [],
    version,
    failover
      ? { chargerCapabilities: { connectors: [], networkFailover: {} } }
      : {},
  );
}

const profile = (
  url: string,
  over: Partial<NetworkConnectionProfile> = {},
): NetworkConnectionProfile => ({
  ocppVersion: "OCPP201",
  ocppTransport: "JSON",
  ocppCsmsUrl: url,
  messageTimeout: 30,
  securityProfile: 1,
  ocppInterface: "Wired0",
  ...over,
});

/** What the transport does around one connection attempt. */
function attempt(cp: ChargePoint, outcome: "fail" | "open"): string {
  const pool = socketOf(cp)["_urlPool"]!;
  const url = pool.next();
  if (outcome === "open") pool.onSuccess();
  else pool.onFailure();
  return url;
}

function connect(cp: ChargePoint): void {
  vi.spyOn(socketOf(cp), "connect").mockImplementation(() => undefined);
  cp.connect();
}

const setVariable = (cp: ChargePoint, variable: string, value: string) =>
  handleSetVariablesV201(
    {
      setVariableData: [
        {
          component: { name: "OCPPCommCtrlr" },
          variable: { name: variable },
          attributeValue: value,
        },
      ],
    },
    cp.configuration,
    {
      networkPriorityProblem: (raw) =>
        networkPriorityProblem(raw, cp.networkProfiles),
    },
  ).setVariableResult[0]!;

describe("network profile variables (B09, B10)", () => {
  it("do not exist without chargerCapabilities.networkFailover, and nothing changes on connect", () => {
    const cp = build("OCPP-2.0.1", false);
    for (const key of [
      "NetworkConfigurationPriority",
      "NetworkProfileConnectionAttempts",
      "ActiveNetworkProfile",
    ]) {
      expect(cp.configuration.get(key)).toBeUndefined();
    }
    connect(cp);
    expect(cp.configuration.get("ActiveNetworkProfile")).toBeUndefined();
    expect(socketOf(cp)["_urlPool"]).toBeNull();
  });

  it("are registered for 2.x only", () => {
    expect(
      DEVICE_MODEL.find("OCPPCommCtrlr", "NetworkConfigurationPriority")
        ?.valuesList,
    ).toContain("0");
    const cp = build();
    expect(cp.configuration.getString("NetworkConfigurationPriority")).toBe("");
    expect(
      cp.configuration.getInteger("NetworkProfileConnectionAttempts"),
    ).toBe(3);
    expect(cp.configuration.getInteger("ActiveNetworkProfile")).toBe(-1);
    expect(
      build("OCPP-1.6J").configuration.get("NetworkConfigurationPriority"),
    ).toBeUndefined();
  });

  it("answers RebootRequired for a priority whose slots hold profiles (B10.FR.01)", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    cp.setNetworkProfile(1, profile("ws://b.example/ocpp"));
    expect(
      setVariable(cp, "NetworkConfigurationPriority", "1,0"),
    ).toMatchObject({ attributeStatus: "RebootRequired" });
    expect(cp.configuration.getString("NetworkConfigurationPriority")).toBe(
      "1,0",
    );
  });

  it("rejects a slot without a profile as InvalidNetworkConf (B10.FR.02)", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    const result = setVariable(cp, "NetworkConfigurationPriority", "0,2");
    expect(result).toMatchObject({
      attributeStatus: "Rejected",
      attributeStatusInfo: { reasonCode: "InvalidNetworkConf" },
    });
    expect(result.attributeStatusInfo?.additionalInfo).toMatch(
      /configurationSlot 2/,
    );
    expect(cp.configuration.getString("NetworkConfigurationPriority")).toBe("");
    // The control plane's write is refused the same way.
    expect(
      cp.configuration.applyChange("NetworkConfigurationPriority", "2"),
    ).toBe("Rejected");
  });

  it("rejects a slot outside the valuesList and a repeated slot", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    for (const bad of ["10", "0,0", "x"]) {
      expect(
        setVariable(cp, "NetworkConfigurationPriority", bad),
      ).toMatchObject({ attributeStatus: "Rejected" });
    }
  });
});

describe("connecting through the priority list (B10)", () => {
  it("keeps the configured URL without a priority list", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    connect(cp);
    expect(socketOf(cp).url).toBe("ws://own.example:8080");
    expect(socketOf(cp)["_urlPool"]).toBeNull();
  });

  it("does not activate a stored profile before the next connect (B09 remarks)", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    cp.configuration.applyChange("NetworkConfigurationPriority", "0");
    expect(socketOf(cp).url).toBe("ws://own.example:8080");
    connect(cp);
    expect(socketOf(cp).url).toBe("ws://a.example/ocpp");
  });

  it("tries each slot NetworkProfileConnectionAttempts times, then the next (B10.FR.03)", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    cp.setNetworkProfile(1, profile("ws://b.example/ocpp"));
    cp.configuration.applyChange("NetworkConfigurationPriority", "1,0");
    cp.configuration.applyChange("NetworkProfileConnectionAttempts", "2");
    connect(cp);
    const urls = [1, 2, 3, 4, 5, 6].map(() => attempt(cp, "fail"));
    expect(urls).toEqual([
      "ws://b.example/ocpp",
      "ws://b.example/ocpp",
      "ws://a.example/ocpp",
      "ws://a.example/ocpp",
      "ws://b.example/ocpp",
      "ws://b.example/ocpp",
    ]);
  });

  it("reports the active slot, sets the security profile and boots again after a switch (B09, B10.FR.10)", () => {
    const cp = build();
    cp.setNetworkProfile(
      0,
      profile("wss://a.example/ocpp", { securityProfile: 2 }),
    );
    cp.configuration.applyChange("NetworkConfigurationPriority", "0");
    connect(cp);
    cp["_parts"].outage.bootOnNextOpen = false;
    attempt(cp, "open");
    expect(cp.configuration.getInteger("ActiveNetworkProfile")).toBe(0);
    expect(cp.configuration.getInteger("SecurityProfile")).toBe(2);
    expect(cp["_parts"].outage.bootOnNextOpen).toBe(true);
  });

  it("skips an unavailable slot, and falls back to its own URL when none is usable", () => {
    const cp = build();
    cp.setNetworkProfile(0, profile("ws://a.example/ocpp"));
    cp.configuration.applyChange("NetworkConfigurationPriority", "0");
    cp.networkProfiles["_slots"].delete(0); // as after a restart
    connect(cp);
    expect(socketOf(cp).url).toBe("ws://own.example:8080");
    expect(cp.configuration.getInteger("ActiveNetworkProfile")).toBe(-1);
  });

  it("never lowers the security profile at activation (B09.FR.04)", () => {
    const cp = build();
    cp.configuration.applyChange("SecurityProfile", "2", { bypassGuard: true });
    cp.setNetworkProfile(
      0,
      profile("wss://a.example/ocpp", { securityProfile: 2 }),
    );
    cp.configuration.applyChange("NetworkConfigurationPriority", "0");
    cp.configuration.applyChange("SecurityProfile", "3", { bypassGuard: true });
    connect(cp);
    expect(socketOf(cp).url).toBe("ws://own.example:8080");
  });

  it("leaves 1.6 charge points alone", () => {
    const cp = build("OCPP-1.6J");
    connect(cp);
    expect(socketOf(cp)["_urlPool"]).toBeNull();
  });
});
