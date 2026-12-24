import { afterEach, describe, expect, it } from "vitest";
import type { ChargePoint } from "../ChargePoint";
import { makeChargePoint } from "./chargePointFixtures";

// OCPP 1.6 §9.1.16 NumberOfConnectors: "The number of physical charging
// connectors of this Charge Point." It follows a connector the operator
// removes, so GetConfiguration does not report one that is gone.
const stations: ChargePoint[] = [];
afterEach(() => {
  for (const s of stations.splice(0)) s.dispose();
});

describe("NumberOfConnectors", () => {
  it("is the connector count at construction", () => {
    const cp = makeChargePoint({ connectorCount: 3 });
    stations.push(cp);
    expect(cp.configuration.getInteger("NumberOfConnectors")).toBe(3);
  });

  it("follows a removed connector", () => {
    const cp = makeChargePoint({ connectorCount: 3 });
    stations.push(cp);
    expect(cp.removeConnector(3)).toBe(true);
    expect(cp.configuration.getInteger("NumberOfConnectors")).toBe(2);
    expect(cp.configuration.read(["NumberOfConnectors"]).known[0]?.value).toBe(
      2,
    );
  });

  it("is unchanged when the connector does not exist", () => {
    const cp = makeChargePoint({ connectorCount: 2 });
    stations.push(cp);
    expect(cp.removeConnector(7)).toBe(false);
    expect(cp.configuration.getInteger("NumberOfConnectors")).toBe(2);
  });
});
