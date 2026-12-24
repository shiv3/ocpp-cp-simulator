import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { CLIOptions } from "../../types";
import { buildBootstrap, resolveCorsPolicy } from "../serverOptions";
import { parseTransportFlags } from "../transportFlags";

class Exit extends Error {
  constructor(readonly code: number | undefined) {
    super(`exit ${code}`);
  }
}

let stderr = "";
const realExit = process.exit;
const realWrite = process.stderr.write.bind(process.stderr);

beforeEach(() => {
  stderr = "";
  process.exit = ((code?: number) => {
    throw new Exit(code);
  }) as never;
  process.stderr.write = ((chunk: unknown) => {
    stderr += String(chunk);
    return true;
  }) as never;
});
afterEach(() => {
  process.exit = realExit;
  process.stderr.write = realWrite as never;
});

const opts = (o: Record<string, unknown>): CLIOptions =>
  ({
    corsOrigins: [],
    allowedHosts: [],
    httpHost: "127.0.0.1",
    trustForwardedHeaders: false,
    trustedProxies: [],
    allowBehaviorCode: false,
    ...o,
  }) as unknown as CLIOptions;

describe("resolveCorsPolicy", () => {
  test("an explicit origin list is an allowlist, copied", () => {
    const origins = ["https://a.example", "https://b.example"];
    const policy = resolveCorsPolicy(opts({ corsOrigins: origins }));
    expect(policy).toEqual({ kind: "allowlist", origins });
    if (policy.kind === "allowlist") expect(policy.origins).not.toBe(origins);
    expect(stderr).toBe("");
  });

  test("a single star opens CORS", () => {
    expect(resolveCorsPolicy(opts({ corsOrigins: ["*"] }))).toEqual({
      kind: "any",
    });
  });

  test("a star next to another origin is just an allowlist entry", () => {
    expect(
      resolveCorsPolicy(opts({ corsOrigins: ["*", "https://a.example"] })),
    ).toEqual({ kind: "allowlist", origins: ["*", "https://a.example"] });
  });

  test.each([
    "127.0.0.1",
    "localhost",
    "::1",
    "[::1]",
    "127.0.0.2",
    "LOCALHOST",
  ])(
    "loopback bind %s with no flag takes local origins only, silently",
    (httpHost) => {
      expect(resolveCorsPolicy(opts({ httpHost }))).toEqual({
        kind: "loopback",
        allowedHosts: [],
      });
      expect(stderr).toBe("");
    },
  );

  test.each(["0.0.0.0", "192.168.1.5", "daemon.example"])(
    "non-loopback bind %s is same-origin and warns",
    (httpHost) => {
      expect(resolveCorsPolicy(opts({ httpHost }))).toEqual({
        kind: "same-origin",
        trustForwardedHeaders: false,
      });
      expect(stderr).toContain(`WARNING: binding to ${httpHost}`);
      expect(stderr).toContain("--cors-origin");
    },
  );

  test("behind a proxy flag the non-loopback warning is not printed", () => {
    expect(
      resolveCorsPolicy(
        opts({ httpHost: "0.0.0.0", trustForwardedHeaders: true }),
      ),
    ).toEqual({ kind: "same-origin", trustForwardedHeaders: true });
    expect(stderr).toBe("");
  });

  test("a listed trusted proxy counts as trusting the headers", () => {
    expect(
      resolveCorsPolicy(
        opts({ httpHost: "0.0.0.0", trustedProxies: ["10.0.0.1"] }),
      ),
    ).toEqual({ kind: "same-origin", trustForwardedHeaders: true });
  });

  test("behavior code forces same-origin even on loopback, with the host allowed", () => {
    expect(
      resolveCorsPolicy(
        opts({ allowBehaviorCode: true, httpHost: "127.0.0.1" }),
      ),
    ).toEqual({
      kind: "same-origin",
      trustForwardedHeaders: false,
      allowedHosts: ["127.0.0.1"],
    });
    expect(stderr).toContain("--allow-behavior-code");
    expect(stderr).toContain("DNS rebinding");
  });

  test("an explicit origin still beats the behavior-code default", () => {
    expect(
      resolveCorsPolicy(
        opts({ allowBehaviorCode: true, corsOrigins: ["https://ui.example"] }),
      ),
    ).toEqual({ kind: "allowlist", origins: ["https://ui.example"] });
    expect(stderr).toBe("");
  });

  test("does not modify the options it was given", () => {
    const o = opts({ httpHost: "0.0.0.0", trustedProxies: ["10.0.0.1"] });
    resolveCorsPolicy(o);
    expect(o.trustForwardedHeaders).toBe(false);
  });
});

describe("buildBootstrap", () => {
  const base = {
    cpId: "CP1",
    wsUrl: "ws://csms/ocpp",
    connectors: 2,
    vendor: "V",
    model: "M",
    ocppVersion: "OCPP-1.6J",
    soapPath: "/soap",
    tls: false,
    labels: { site: "a" },
  };

  test("no --cp-id means no bootstrap charge point", () => {
    expect(buildBootstrap(opts({ cpId: "" }))).toBeNull();
    expect(buildBootstrap(opts({ cpId: undefined }))).toBeNull();
  });

  test("carries the identity and endpoint flags", () => {
    const b = buildBootstrap(opts(base));
    expect(b).toMatchObject({
      cpId: "CP1",
      wsUrl: "ws://csms/ocpp",
      centralSystemUrl: "ws://csms/ocpp",
      connectors: 2,
      vendor: "V",
      model: "M",
      ocppVersion: "OCPP-1.6J",
      labels: { site: "a" },
    });
  });

  test("optional groups are absent when not set", () => {
    const b = buildBootstrap(opts(base))!;
    for (const key of [
      "txUpdatedMeterValues",
      "inboundValidation",
      "transport",
      "behaviors",
      "behaviorParams",
      "reservationAuthorizeIdTag",
      "emptyMeterValues",
      "meterValueDecimalSeparator",
    ]) {
      expect(key in b).toBe(false);
    }
  });

  test("a false txUpdatedMeterValues is still carried (it is a decision)", () => {
    expect(
      buildBootstrap(opts({ ...base, txUpdatedMeterValues: false }))
        ?.txUpdatedMeterValues,
    ).toBe(false);
  });

  test("station options, transport and behaviors travel along", () => {
    const b = buildBootstrap(
      opts({
        ...base,
        reservationAuthorizeIdTag: true,
        emptyMeterValues: true,
        meterValueDecimalSeparator: ",",
        transport: { reconnect: { maxAttempts: 3 } },
        inboundValidation: "enforce",
        useBehaviors: ["a", "b"],
        behaviorParams: { a: { x: 1 } },
      }),
    )!;
    expect(b.reservationAuthorizeIdTag).toBe(true);
    expect(b.emptyMeterValues).toBe(true);
    expect(b.meterValueDecimalSeparator).toBe(",");
    expect(b.transport).toEqual({ reconnect: { maxAttempts: 3 } });
    expect(b.inboundValidation).toBe("enforce");
    expect(b.behaviors).toEqual(["a", "b"]);
    expect(b.behaviorParams).toEqual({ a: { x: 1 } });
  });

  test("empty behavior lists and params are left out", () => {
    const b = buildBootstrap(
      opts({ ...base, useBehaviors: [], behaviorParams: {} }),
    )!;
    expect("behaviors" in b).toBe(false);
    expect("behaviorParams" in b).toBe(false);
  });

  test("the behavior list is a copy", () => {
    const list = ["a"];
    const b = buildBootstrap(opts({ ...base, useBehaviors: list }))!;
    expect(b.behaviors).not.toBe(list);
  });

  test("only an explicit SOAP callback URL travels with the charge point", () => {
    const b = buildBootstrap(
      opts({
        ...base,
        soapCallbackUrl: "http://derived/soap",
        soapCallbackUrlExplicit: null,
      }),
    )!;
    expect(b.soapCallbackUrl).toBeUndefined();
    const e = buildBootstrap(
      opts({ ...base, soapCallbackUrlExplicit: "http://me/soap" }),
    )!;
    expect(e.soapCallbackUrl).toBe("http://me/soap");
  });
});

describe("parseTransportFlags", () => {
  test("no flags gives an empty config", () => {
    expect(parseTransportFlags({}, {}, undefined)).toEqual({});
  });

  test("reconnect flags come back under reconnect", () => {
    const t = parseTransportFlags({ maxAttempts: 3 }, {}, "OCPP-1.6J");
    expect(t.reconnect?.maxAttempts).toBe(3);
    expect(t.ws).toBeUndefined();
  });

  test("a ws flag the runtime honours is returned", () => {
    const t = parseTransportFlags(
      {},
      { handshakeTimeoutMs: 5000 },
      "OCPP-1.6J",
    );
    expect(t.ws?.handshakeTimeoutMs).toBe(5000);
  });

  test("an invalid value names the path and exits 1", () => {
    expect(() =>
      parseTransportFlags({ maxAttempts: -5 }, {}, undefined),
    ).toThrow(Exit);
    expect(stderr).toStartWith(
      "Error: invalid transport flags: reconnect.maxAttempts",
    );
  });

  test("an unknown ws key is refused", () => {
    let code: number | undefined;
    try {
      parseTransportFlags({}, { bogus: 1 }, "OCPP-1.6J");
    } catch (e) {
      code = (e as Exit).code;
    }
    expect(code).toBe(1);
    expect(stderr).toContain("invalid transport flags");
  });

  test("ws flags with a SOAP version exit 1 with the reason", () => {
    let code: number | undefined;
    try {
      parseTransportFlags({}, { handshakeTimeoutMs: 5000 }, "OCPP-1.6S");
    } catch (e) {
      code = (e as Exit).code;
    }
    expect(code).toBe(1);
    expect(stderr).toContain("the SOAP versions have none");
  });

  test("reconnect flags are fine with a SOAP version", () => {
    expect(
      parseTransportFlags({ maxAttempts: 2 }, {}, "OCPP-1.6S").reconnect
        ?.maxAttempts,
    ).toBe(2);
  });
});
