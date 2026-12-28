import { describe, expect, it } from "vitest";
import {
  buildSnapshot,
  readSnapshot,
  SNAPSHOT_SCHEMA,
  SnapshotRefusal,
} from "../snapshot";
import type { StationDocument } from "../stationDocument";

const doc = (over: Record<string, unknown> = {}): StationDocument =>
  ({ schema: 1, ...over }) as StationDocument;

const secret = (key: string) => key === "AuthorizationKey";

describe("buildSnapshot", () => {
  it("is the envelope with empty parts for what is filled in later", () => {
    const s = buildSnapshot(doc(), "OCPP-1.6J", { isSecretVariable: secret });
    expect(s).toEqual({
      schema: SNAPSHOT_SCHEMA,
      station: { schema: 1 },
      protocol: { version: "OCPP-1.6J", state: null },
      outbox: null,
      connectors: null,
      engine: null,
      withheld: [],
    });
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it("leaves a derived value out so a restore cannot freeze it", () => {
    const d = doc({
      variables: {
        byKey: {
          "~HeartbeatInterval": { actual: 60, derived: 300 },
          "~Cert": { derived: 2 },
        },
      },
    });
    const s = buildSnapshot(d, "OCPP-1.6J", { isSecretVariable: secret });
    expect(s.station.variables).toEqual({
      byKey: { "~HeartbeatInterval": { actual: 60 } },
    });
    expect(d.variables?.byKey["~Cert"]).toEqual({ derived: 2 });
  });

  it("leaves a secret out by default and names it", () => {
    const d = doc({
      variables: {
        byKey: {
          "~AuthorizationKey": { actual: "hunter2hunter2hunter2" },
          "~Other": { actual: 1 },
        },
      },
    });
    const s = buildSnapshot(d, "OCPP-1.6J", { isSecretVariable: secret });
    expect(JSON.stringify(s)).not.toContain("hunter2");
    expect(s.withheld).toEqual(["variables.AuthorizationKey"]);
    expect(s.station.variables?.byKey).toEqual({ "~Other": { actual: 1 } });
  });

  it("takes the secrets along only when asked", () => {
    const d = doc({
      variables: { byKey: { "~AuthorizationKey": { actual: "k".repeat(16) } } },
    });
    const s = buildSnapshot(d, "OCPP-1.6J", {
      isSecretVariable: secret,
      includeSecrets: true,
    });
    expect(s.withheld).toEqual([]);
    expect(s.station.variables?.byKey["~AuthorizationKey"]).toEqual({
      actual: "k".repeat(16),
    });
  });

  it("withholds the subscriber identifiers of the SIM card by default", () => {
    const d = doc({
      modem: {
        present: true,
        networkInterface: "cellular",
        reporting: "iccid",
        seq: 1,
        sim: {
          simId: "cp-sim-1",
          iccid: "8944501234567890123",
          imsi: "310150123456789",
          operator: "Op",
          subscription: "active",
        },
      },
    });
    const s = buildSnapshot(d, "OCPP-2.0.1", { isSecretVariable: secret });
    expect(s.station.modem?.sim).toEqual({
      simId: "cp-sim-1",
      operator: "Op",
      subscription: "active",
    });
    expect(s.withheld).toEqual(["modem.sim.iccid", "modem.sim.imsi"]);
    const all = buildSnapshot(d, "OCPP-2.0.1", {
      isSecretVariable: secret,
      includeSecrets: true,
    });
    expect(all.station.modem?.sim?.iccid).toBe("8944501234567890123");
  });

  describe("the boot facts of the registration slice", () => {
    const fact = (payload: Record<string, unknown>) =>
      JSON.stringify([payload, "ws://user:pw@csms.example/ocpp", "CP-1"]);
    const withSim = fact({
      chargePointVendor: "Acme",
      iccid: "8944501234567890123",
      imsi: "310150123456789",
    });
    const plain = fact({ chargePointVendor: "Acme" });

    it("leaves out a fact that holds a SIM identifier, and keeps the rest", () => {
      const d = doc({
        registration: {
          accepted: true,
          bootedWith: withSim,
          sentFingerprint: withSim,
        },
      });
      const s = buildSnapshot(d, "OCPP-1.6J", { isSecretVariable: secret });
      expect(s.station.registration).toEqual({ accepted: true });
      expect(s.withheld).toEqual([
        "registration.bootedWith",
        "registration.sentFingerprint",
      ]);
      expect(JSON.stringify(s)).not.toContain("8944501234567890123");
      expect(JSON.stringify(s)).not.toContain("310150123456789");
    });

    it("takes the facts along when secrets are asked for", () => {
      const d = doc({ registration: { bootedWith: withSim } });
      const s = buildSnapshot(d, "OCPP-1.6J", {
        isSecretVariable: secret,
        includeSecrets: true,
      });
      expect(s.station.registration?.bootedWith).toContain(
        "8944501234567890123",
      );
    });

    it("never carries the CSMS address, secrets or not", () => {
      const d = doc({
        registration: { bootedWith: plain, sentFingerprint: plain },
      });
      for (const includeSecrets of [false, true]) {
        const s = buildSnapshot(d, "OCPP-1.6J", {
          isSecretVariable: secret,
          includeSecrets,
        });
        const { bootedWith, sentFingerprint } = s.station.registration ?? {};
        for (const kept of [bootedWith, sentFingerprint]) {
          expect(JSON.parse(kept ?? "null")).toEqual([
            { chargePointVendor: "Acme" },
            null,
            "CP-1",
          ]);
        }
        expect(JSON.stringify(s)).not.toContain("csms.example");
        expect(s.withheld).toEqual([]);
      }
    });
  });

  it("does not change the document it was given", () => {
    const d = doc({
      variables: { byKey: { "~AuthorizationKey": { actual: "x" } } },
    });
    const copy = JSON.stringify(d);
    buildSnapshot(d, "OCPP-1.6J", { isSecretVariable: secret });
    expect(JSON.stringify(d)).toBe(copy);
  });
});

describe("readSnapshot", () => {
  const own = () =>
    JSON.parse(
      JSON.stringify(
        buildSnapshot(doc(), "OCPP-1.6J", { isSecretVariable: secret }),
      ),
    ) as Record<string, unknown>;
  const refusal = (value: unknown, version = "OCPP-1.6J") => {
    try {
      readSnapshot(value, version);
    } catch (error) {
      expect(error).toBeInstanceOf(SnapshotRefusal);
      return error as SnapshotRefusal;
    }
    throw new Error("not refused");
  };

  it("reads what buildSnapshot made", () => {
    const s = own();
    expect(readSnapshot(s, "OCPP-1.6J")).toEqual(s);
  });

  it("refuses a snapshot of another OCPP version, saying so (D7)", () => {
    const error = refusal(own(), "OCPP-2.0.1");
    expect(error.reason).toBe("otherVersion");
    expect(error.message).toContain("OCPP-1.6J");
    expect(error.message).toContain("OCPP-2.0.1");
  });

  it("refuses a newer schema and a newer part with a message that says to update", () => {
    expect(refusal({ ...own(), schema: SNAPSHOT_SCHEMA + 1 }).reason).toBe(
      "newerSchema",
    );
    expect(refusal({ ...own(), connectors: { v: 2, data: {} } }).reason).toBe(
      "newerPart",
    );
    expect(
      refusal({
        ...own(),
        protocol: { version: "OCPP-1.6J", state: { v: 1, data: {} } },
      }).reason,
    ).toBe("newerPart");
  });

  it("refuses what is not a snapshot", () => {
    for (const value of [null, 7, [], {}, { ...own(), station: null }]) {
      expect(refusal(value).reason).toBe("malformed");
    }
    expect(refusal({ ...own(), withheld: [1] }).reason).toBe("malformed");
  });
});
