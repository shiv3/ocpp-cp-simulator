import { describe, expect, it } from "vitest";

import {
  cpListItemSchema,
  eventToWire,
  redactCp,
  redactSimulatorConfig,
  redactUrl,
  registryCpToWire,
  statusToWire,
  wireCpConfigSchema,
} from "../events";
import { eventEnvelopeSchema, subscribeResultSchema } from "../envelope";

const fullConfig = {
  wsUrl: "ws://user:wire-url-secret@host:9000/ocpp",
  centralSystemUrl: "https://central:wire-central-secret@csms.test/ocpp",
  soapCallbackUrl: "https://soap:wire-soap-secret@cp.test/ocpp/soap",
  ocppVersion: "OCPP-1.6J",
  connectors: 2,
  vendor: "Acme",
  model: "X1",
  basicAuth: { username: "u", password: "wire-basic-secret" },
  securityProfile: 3 as const,
  cpoName: "Example CPO",
  txUpdatedMeterValues: true,
  tlsCaPath: "/etc/ocpp/ca.pem",
  tlsCertPath: "/etc/ocpp/client.pem",
  tlsKeyPath: "/etc/ocpp/client-key.pem",
  bootNotification: { firmwareVersion: "1.0", iccid: "8900" },
};

const fullStatus = {
  id: "CP1",
  status: "Available",
  error: "",
  connectors: [
    {
      id: 1,
      status: "Available",
      availability: "Operative",
      meterValue: 0,
      transactionId: null,
      soc: null,
      mode: "normal",
      autoResetToAvailable: false,
      autoMeterValueConfig: null,
      evSettings: null,
      chargingProfile: null,
      chargingProfiles: [],
      transactionStartTime: null,
      transactionTagId: null,
      transactionBatteryCapacityKwh: null,
    },
  ],
  heartbeat: { intervalSeconds: 0, lastSentAt: null },
  config: fullConfig,
};

const secretValues = [
  "wire-basic-secret",
  "wire-url-secret",
  "wire-central-secret",
  "wire-soap-secret",
  "wire-config-password",
  "wire-config-url-secret",
  "wire-tls-ca-material",
  "wire-tls-cert-material",
  "wire-tls-key-material",
  "wire-tls-passphrase",
  "wire-authorization-key",
];

function secretHits(value: unknown, path = "$"): string[] {
  if (typeof value === "string") {
    return secretValues
      .filter((secret) => value.includes(secret))
      .map((secret) => `${path} contains ${secret}`);
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      secretHits(item, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, nested]) => secretHits(nested, `${path}.${key}`),
    );
  }
  return [];
}

function passwordKeyHits(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) =>
      passwordKeyHits(item, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, nested]) => [
        ...(key === "password" ? [`${path}.${key}`] : []),
        ...passwordKeyHits(nested, `${path}.${key}`),
      ],
    );
  }
  return [];
}

function expectNoSecrets(value: unknown): void {
  expect(secretHits(value)).toEqual([]);
  expect(passwordKeyHits(value)).toEqual([]);
}

describe("redaction (Sec-2)", () => {
  it("redactUrl strips embedded credentials", () => {
    expect(redactUrl("ws://user:pass@host:9000/ocpp")).toBe(
      "ws://host:9000/ocpp",
    );
    expect(redactUrl("ws://host/ocpp")).toBe("ws://host/ocpp");
  });

  it("redactCp drops the password and strips wsUrl creds", () => {
    const w = redactCp(fullConfig);
    expect(w.basicAuth).toEqual({ username: "u" });
    expect((w.basicAuth as Record<string, unknown>).password).toBeUndefined();
    expect(w.wsUrl).toBe("ws://host:9000/ocpp");
    expect(w.centralSystemUrl).toBe("https://csms.test/ocpp");
    expect(w.soapCallbackUrl).toBe("https://cp.test/ocpp/soap");
    expect(w).toMatchObject({
      securityProfile: 3,
      cpoName: "Example CPO",
      txUpdatedMeterValues: true,
      tlsCaPath: "/etc/ocpp/ca.pem",
      tlsCertPath: "/etc/ocpp/client.pem",
      tlsKeyPath: "/etc/ocpp/client-key.pem",
    });
    expect(wireCpConfigSchema.safeParse(w).success).toBe(true);
    expectNoSecrets(w);
  });

  it("redactCp carries transport and strips the proxy credentials (#683, #684)", () => {
    const w = redactCp({
      ...fullConfig,
      transport: {
        reconnect: { mode: "fixed", baseDelayMs: 5000 },
        ws: { proxy: "http://puser:proxy-secret@proxy.test:3128" },
      },
    });
    expect(w.transport).toEqual({
      reconnect: { mode: "fixed", baseDelayMs: 5000 },
      ws: { proxy: "http://proxy.test:3128/" },
    });
    expect(JSON.stringify(w)).not.toContain("proxy-secret");
    expect(wireCpConfigSchema.safeParse(w).success).toBe(true);
    expect(redactCp(fullConfig)).not.toHaveProperty("transport");
  });

  it("redactCp ignores inline TLS material if a caller accidentally supplies it", () => {
    const w = redactCp({
      ...fullConfig,
      tls: {
        ca: "wire-tls-ca-material",
        cert: "wire-tls-cert-material",
        key: "wire-tls-key-material",
      },
      authorizationKey: "wire-authorization-key",
    } as typeof fullConfig);

    expectNoSecrets(w);
  });

  it("wireCpConfigSchema is strict and rejects a password field", () => {
    const ok = wireCpConfigSchema.safeParse(redactCp(fullConfig));
    expect(ok.success).toBe(true);
    const withPw = wireCpConfigSchema.safeParse({
      ...redactCp(fullConfig),
      basicAuth: { username: "u", password: "p" },
    });
    expect(withPw.success).toBe(false);
  });

  it("carries labels through redactCp, the list item and the status (#446)", () => {
    const labels = { site: "oberkirch-01", env: "lab" };
    const config = { ...fullConfig, labels };
    expect(redactCp(config).labels).toEqual(labels);
    const item = registryCpToWire({ id: "CP1", status: "Available", config });
    expect(cpListItemSchema.parse(item).labels).toEqual(labels);
    expect(statusToWire({ ...fullStatus, config }).config?.labels).toEqual(
      labels,
    );
    expect(
      wireCpConfigSchema.safeParse({
        ...redactCp(fullConfig),
        labels: { "bad key": "x" },
      }).success,
    ).toBe(false);
  });

  it("statusToWire redacts the embedded config", () => {
    const s = statusToWire(fullStatus);
    expectNoSecrets(s);
    expect(s.config?.basicAuth).toEqual({ username: "u" });
    expect(s.connectors[0]?.id).toBe(1);
  });

  it("registryCpToWire builds a redacted CpListItem", () => {
    const item = registryCpToWire({
      id: "CP1",
      status: "Available",
      config: fullConfig,
    });
    expect(cpListItemSchema.safeParse(item).success).toBe(true);
    expect(item.cpId).toBe("CP1");
    expectNoSecrets(item);
  });

  it("redactSimulatorConfig drops passwords and strips URL credentials", () => {
    const wire = redactSimulatorConfig({
      wsURL: "ws://config-user:wire-config-url-secret@host:9000/ocpp",
      ChargePointID: "CP1",
      connectorNumber: 1,
      tagID: "TAG",
      ocppVersion: "OCPP-1.6J",
      basicAuthSettings: {
        enabled: true,
        username: "config-user",
        password: "wire-config-password",
      },
      autoMeterValueSetting: {
        enabled: false,
        interval: 30,
        value: 10,
      },
      Experimental: null,
      BootNotification: {
        chargePointVendor: "Vendor",
        chargePointModel: "Model",
      },
    });

    expect(wire.wsURL).toBe("ws://host:9000/ocpp");
    expect(wire.basicAuthSettings).toEqual({
      enabled: true,
      username: "config-user",
    });
    expectNoSecrets(wire);
  });

  it("eventToWire defensively strips passwords, URL credentials, and TLS material", () => {
    const evt = eventToWire({
      event: "status_change",
      data: {
        status: "Charging",
        callbackUrl: "wss://event-user:wire-url-secret@example.test/ocpp",
        basicAuth: { username: "u", password: "wire-basic-secret" },
        tls: {
          ca: "wire-tls-ca-material",
          cert: "wire-tls-cert-material",
          key: "wire-tls-key-material",
          passphrase: "wire-tls-passphrase",
          serverName: "example.test",
        },
      },
    });

    expect(evt.data).toEqual({
      status: "Charging",
      callbackUrl: "wss://example.test/ocpp",
      basicAuth: { username: "u" },
      tls: { serverName: "example.test" },
    });
    expectNoSecrets(evt);
  });
});

describe("envelopes", () => {
  it("eventEnvelopeSchema keeps an optional positive integer seq on cp envelopes (ARCH-08)", () => {
    const base = {
      kind: "cp",
      cpId: "CP1",
      evt: { event: "status_change", data: { status: "Charging" } },
    };
    expect(eventEnvelopeSchema.parse({ ...base, seq: 7 })).toMatchObject({
      seq: 7,
    });
    expect(eventEnvelopeSchema.parse(base)).not.toHaveProperty("seq");
    expect(eventEnvelopeSchema.safeParse({ ...base, seq: 0 }).success).toBe(
      false,
    );
    expect(eventEnvelopeSchema.safeParse({ ...base, seq: 1.5 }).success).toBe(
      false,
    );
  });

  it("eventEnvelopeSchema discriminates on kind", () => {
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "cp",
        cpId: "CP1",
        evt: { event: "status_change", data: { status: "Charging" } },
      }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "registry",
        change: "removed",
        cp: undefined,
      }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "config",
        event: "config-changed",
        config: redactSimulatorConfig({
          wsURL: "ws://host:9000/ocpp",
          ChargePointID: "CP1",
          connectorNumber: 1,
          tagID: "TAG",
          ocppVersion: "OCPP-1.6J",
          basicAuthSettings: {
            enabled: true,
            username: "config-user",
            password: "wire-config-password",
          },
          autoMeterValueSetting: {
            enabled: false,
            interval: 30,
            value: 10,
          },
          Experimental: null,
          BootNotification: null,
        }),
      }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "scenario-definitions",
        event: "scenario-definitions-changed",
        cpId: "CP1",
        connectorId: 1,
        definitions: [{ id: "scenario-1" }],
      }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "file-reload",
        event: "file-reloaded",
        target: "id-tags",
        path: "/srv/tags.json",
        cpId: "CP1",
        connectorId: null,
        scenarioId: null,
        outcome: "applied",
        error: null,
      }).success,
    ).toBe(true);
    expect(
      eventEnvelopeSchema.safeParse({ cpId: "CP1", evt: {} }).success,
    ).toBe(false);
  });

  it("file-reload envelopes accept a path as long as the input side does (#314)", () => {
    // The bound used to be STR_1K while `load_scenario`'s and
    // `run_scenario_file`'s `file` params are STR_64K. A path over 1024
    // characters is legal under Linux's PATH_MAX, so the reload was applied and
    // then the envelope failed validation — the manager caught the throw and
    // subscribers silently got nothing for a change that had happened. `--watch`
    // emits the *resolved absolute* path, which is longer still.
    const longPath = `/srv/${"d".repeat(2_000)}/tags.json`;
    expect(longPath.length).toBeGreaterThan(1_024);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "file-reload",
        event: "file-reloaded",
        target: "id-tags",
        path: longPath,
        cpId: "CP1",
        connectorId: null,
        scenarioId: null,
        outcome: "applied",
        error: null,
      }).success,
    ).toBe(true);
    // The rejection messages quote the path, so the error field has to hold one
    // too or the same event goes missing on the outcome that matters most.
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "file-reload",
        event: "file-reloaded",
        target: "id-tags",
        path: longPath,
        cpId: "CP1",
        connectorId: null,
        scenarioId: null,
        outcome: "rejected",
        error: `idTagPool.file "${longPath}" is not valid JSON`,
      }).success,
    ).toBe(true);
  });

  it("file-reload envelopes accept any id a definition can carry (#314)", () => {
    // A file-backed scenario gets only a minimal shape check, so an id past the
    // generic 64 KB string cap is accepted while the definition stays under its
    // own size gate — and the reload then applied while this envelope rejected
    // it, swallowing the event. The bound is the definition's, so an id inside
    // a definition that passed the size gate always fits.
    const longId = "s".repeat(70_000);
    expect(longId.length).toBeGreaterThan(65_536);
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "file-reload",
        event: "file-reloaded",
        target: "scenario",
        path: "/srv/s.json",
        cpId: "CP1",
        connectorId: 1,
        scenarioId: longId,
        outcome: "applied",
        error: null,
      }).success,
    ).toBe(true);
  });

  it("file-reload envelopes carry the outcome the consumer branches on (#314)", () => {
    // The three outcomes are the contract: applied means the new copy is live,
    // deferred means it is held until the session ends, rejected means the
    // previous good copy is untouched. A fourth value would silently reach a
    // console that only knows these three.
    const base = {
      kind: "file-reload" as const,
      event: "file-reloaded" as const,
      target: "scenario" as const,
      path: "/srv/s.json",
      cpId: "CP1",
      connectorId: 1,
      scenarioId: "s1",
      error: null,
    };
    for (const outcome of ["applied", "deferred", "rejected"]) {
      expect(eventEnvelopeSchema.safeParse({ ...base, outcome }).success).toBe(
        true,
      );
    }
    expect(
      eventEnvelopeSchema.safeParse({ ...base, outcome: "maybe" }).success,
    ).toBe(false);
    expect(
      eventEnvelopeSchema.safeParse({
        ...base,
        outcome: "applied",
        target: "blueprint",
      }).success,
    ).toBe(false);
    // connectorId is nullable but never 0: an idTag reload is charge-point
    // wide, and a connector id is 1-based everywhere else on this wire.
    expect(
      eventEnvelopeSchema.safeParse({
        ...base,
        outcome: "applied",
        connectorId: 0,
      }).success,
    ).toBe(false);
  });

  it("config event envelopes reject unredacted passwords", () => {
    expect(
      eventEnvelopeSchema.safeParse({
        kind: "config",
        event: "config-changed",
        config: {
          wsURL: "ws://host:9000/ocpp",
          ChargePointID: "CP1",
          connectorNumber: 1,
          tagID: "TAG",
          ocppVersion: "OCPP-1.6J",
          basicAuthSettings: {
            enabled: true,
            username: "config-user",
            password: "wire-config-password",
          },
          autoMeterValueSetting: {
            enabled: false,
            interval: 30,
            value: 10,
          },
          Experimental: null,
          BootNotification: null,
        },
      }).success,
    ).toBe(false);
  });

  it("subscribeResultSchema validates a snapshot", () => {
    const r = subscribeResultSchema.safeParse({
      subscribed: ["registry"],
      snapshot: {
        cps: [
          registryCpToWire({
            id: "CP1",
            status: "Available",
            config: fullConfig,
          }),
        ],
        perCp: {},
      },
    });
    expect(r.success).toBe(true);
  });
});
