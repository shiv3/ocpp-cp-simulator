import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChargePointInitOptions } from "../../types";
import {
  labelsColumn,
  mergeTlsOptions,
  parsePersistedSecurityProfile,
  preserveOmittedInit,
  restoreBehaviorParams,
  restoreBehaviors,
  restoreCapabilityProfile,
  restoreChargerCapabilities,
  restoreLabels,
  restoreTransport,
  safeJsonParse,
  type ChargePointRow,
} from "../registry/rowMapping";

let warnings: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warnings = [];
  console.warn = (...a: unknown[]) => void warnings.push(a.join(" "));
});
afterEach(() => {
  console.warn = realWarn;
});

const row = (o: Partial<ChargePointRow> = {}): ChargePointRow =>
  ({ cp_id: "CP1", ...o }) as ChargePointRow;

describe("safeJsonParse", () => {
  test("parses JSON and gives null for null, empty and broken text", () => {
    expect(safeJsonParse('{"a":1}')).toEqual({ a: 1 });
    expect(safeJsonParse("[1,2]")).toEqual([1, 2]);
    expect(safeJsonParse(null)).toBeNull();
    expect(safeJsonParse("")).toBeNull();
    expect(safeJsonParse("{nope")).toBeNull();
  });
  test("the text null parses to null too", () => {
    expect(safeJsonParse("null")).toBeNull();
  });
});

describe("labels", () => {
  test("no labels and the empty map are NULL in the column", () => {
    expect(labelsColumn(undefined)).toBeNull();
    expect(labelsColumn({})).toBeNull();
  });
  test("a map is stored as JSON and reads back", () => {
    const text = labelsColumn({ site: "a" });
    expect(text).toBe('{"site":"a"}');
    expect(restoreLabels(row({ labels: text }))).toEqual({ site: "a" });
  });
  test("a damaged value loses the labels with a warning, not the row", () => {
    expect(restoreLabels(row({ labels: '{"site":5}' }))).toBeUndefined();
    expect(warnings[0]).toContain("ignoring invalid stored labels for CP1");
  });
  test("an absent or unparsable value is undefined; only a parsable bad one warns", () => {
    expect(restoreLabels(row({ labels: null }))).toBeUndefined();
    expect(restoreLabels(row({ labels: "{nope" }))).toBeUndefined();
    expect(warnings).toEqual([]);
  });
});

describe("restoreTransport", () => {
  test("restores a valid stored config", () => {
    const stored = JSON.stringify({ reconnect: { maxAttempts: 3 } });
    expect(restoreTransport(row({ transport_options: stored }))).toEqual({
      transport: { reconnect: { maxAttempts: 3 } },
    });
  });
  test("nothing stored restores nothing, silently", () => {
    expect(restoreTransport(row({ transport_options: null }))).toEqual({});
    expect(warnings).toEqual([]);
  });
  test("a stored value that fails the schema is dropped with a warning", () => {
    const bad = JSON.stringify({ reconnect: { maxAttempts: -9 } });
    expect(restoreTransport(row({ transport_options: bad }))).toEqual({});
    expect(warnings[0]).toContain(
      "ignoring invalid stored transport options for CP1",
    );
  });
});

describe("restoreChargerCapabilities", () => {
  test("a valid object is restored as it is", () => {
    const caps = { connectors: [{ connectorId: 1, maxDeliveryPowerW: 7000 }] };
    expect(restoreChargerCapabilities(JSON.stringify(caps))).toEqual({
      chargerCapabilities: caps,
    });
  });
  test("null, broken text and an invalid object restore nothing", () => {
    expect(restoreChargerCapabilities(null)).toEqual({});
    expect(restoreChargerCapabilities("{nope")).toEqual({});
    expect(
      restoreChargerCapabilities(
        JSON.stringify({
          connectors: [{ connectorId: 0, maxDeliveryPowerW: -1 }],
        }),
      ),
    ).toEqual({});
  });
});

describe("restoreCapabilityProfile", () => {
  test("restores the known fields", () => {
    const raw = JSON.stringify({
      disabledActions: ["ReserveNow"],
      triggerMessageTargets: ["Heartbeat"],
      disabledActionErrorCode: "NotSupported",
      statusTransitions: "enforce",
    });
    expect(restoreCapabilityProfile(raw)).toEqual({
      capabilityProfile: {
        disabledActions: ["ReserveNow"],
        triggerMessageTargets: ["Heartbeat"],
        disabledActionErrorCode: "NotSupported",
        statusTransitions: "enforce",
      },
    });
  });
  test("an empty list is kept: [] means none", () => {
    expect(
      restoreCapabilityProfile(JSON.stringify({ triggerMessageTargets: [] })),
    ).toEqual({ capabilityProfile: { triggerMessageTargets: [] } });
  });
  test("a value this build does not know is absent, the rest stays", () => {
    const raw = JSON.stringify({
      disabledActions: ["A", 5],
      disabledActionErrorCode: "FromTheFuture",
      statusTransitions: "strictest",
      triggerMessageTargets: ["Heartbeat"],
    });
    expect(restoreCapabilityProfile(raw)).toEqual({
      capabilityProfile: { triggerMessageTargets: ["Heartbeat"] },
    });
  });
  test("null, text that is not an object, and broken text restore nothing", () => {
    expect(restoreCapabilityProfile(null)).toEqual({});
    expect(restoreCapabilityProfile('"x"')).toEqual({});
    expect(restoreCapabilityProfile("{nope")).toEqual({});
  });
});

describe("parsePersistedSecurityProfile", () => {
  test("NULL is undefined and 0..3 are kept", () => {
    expect(
      parsePersistedSecurityProfile(row({ security_profile: null })),
    ).toBeUndefined();
    for (const p of [0, 1, 2, 3]) {
      expect(parsePersistedSecurityProfile(row({ security_profile: p }))).toBe(
        p as never,
      );
    }
  });
  test("anything else refuses to restore, naming the charge point", () => {
    expect(() =>
      parsePersistedSecurityProfile(row({ security_profile: 4 })),
    ).toThrow('Refusing to restore CP "CP1": invalid securityProfile 4.');
    expect(() =>
      parsePersistedSecurityProfile(row({ security_profile: -1 })),
    ).toThrow();
  });
});

function library(loaded: Record<string, { fit?: string | null }>) {
  const checked: unknown[] = [];
  return {
    checked,
    lib: {
      get: (id: string) => (id in loaded ? { id, api: 1, on: {} } : undefined),
      ids: () => Object.keys(loaded),
      select: (sel?: readonly string[]) => sel ?? Object.keys(loaded),
      checkParams: (running: unknown, params: Record<string, unknown>) => {
        checked.push([running, params]);
        const id = Object.keys(params)[0];
        if (id === "bad") throw new Error("params of bad do not fit");
      },
    } as never,
  };
}

describe("restoreBehaviors", () => {
  test("no stored selection and everything fits leaves the init alone", () => {
    const { lib } = library({ a: {}, b: {} });
    expect(
      restoreBehaviors(row({ behaviors: null }), lib, "OCPP-1.6J"),
    ).toEqual({
      init: {},
    });
  });

  test("a stored selection that all fits is applied, with no column rewrite", () => {
    const { lib } = library({ a: {}, b: {} });
    expect(
      restoreBehaviors(row({ behaviors: '["a"]' }), lib, "OCPP-1.6J"),
    ).toEqual({ init: { behaviors: ["a"] } });
  });

  test("an id the run did not load is dropped with a warning and the column is kept", () => {
    const { lib } = library({ a: {} });
    const out = restoreBehaviors(
      row({ behaviors: '["a","gone"]' }),
      lib,
      "OCPP-1.6J",
    );
    expect(out).toEqual({ init: { behaviors: ["a"] }, column: '["a","gone"]' });
    expect(warnings[0]).toContain(
      "behavior gone is left out: is not loaded in this run",
    );
  });

  test("a stored value that cannot be read selects none, and keeps the column", () => {
    const { lib } = library({ a: {} });
    for (const stored of ["{nope", '{"a":1}', "[1,2]"]) {
      warnings = [];
      expect(
        restoreBehaviors(row({ behaviors: stored }), lib, "OCPP-1.6J"),
      ).toEqual({
        init: { behaviors: [] },
        column: stored,
      });
      expect(warnings[0]).toContain("the stored behaviors cannot be read");
    }
  });

  test("an empty stored list stays an empty selection", () => {
    const { lib } = library({ a: {} });
    expect(
      restoreBehaviors(row({ behaviors: "[]" }), lib, "OCPP-1.6J"),
    ).toEqual({
      init: { behaviors: [] },
    });
  });
});

describe("restoreBehaviorParams", () => {
  test("nothing stored restores nothing, silently", () => {
    const { lib } = library({ a: {} });
    expect(
      restoreBehaviorParams(row({ behavior_params: null }), lib, undefined),
    ).toEqual({});
    expect(warnings).toEqual([]);
  });

  test("keeps the sets that fit", () => {
    const { lib } = library({ a: {} });
    expect(
      restoreBehaviorParams(
        row({ behavior_params: '{"a":{"n":1}}' }),
        lib,
        undefined,
      ),
    ).toEqual({ behaviorParams: { a: { n: 1 } } });
  });

  test("leaves out a set that no longer fits, with its reason, and keeps the others", () => {
    const { lib } = library({ a: {}, bad: {} });
    const out = restoreBehaviorParams(
      row({ behavior_params: '{"a":{"n":1},"bad":{"n":2}}' }),
      lib,
      undefined,
    );
    expect(out).toEqual({ behaviorParams: { a: { n: 1 } } });
    expect(warnings[0]).toContain(
      "the stored params of bad are left out: params of bad do not fit",
    );
  });

  test("when nothing is kept the result is empty", () => {
    const { lib } = library({ bad: {} });
    expect(
      restoreBehaviorParams(
        row({ behavior_params: '{"bad":{}}' }),
        lib,
        undefined,
      ),
    ).toEqual({});
  });

  test("unreadable text, an array and a scalar fall back to the defaults with a warning", () => {
    const { lib } = library({ a: {} });
    for (const stored of ["{nope", "[1]", "5"]) {
      warnings = [];
      expect(
        restoreBehaviorParams(row({ behavior_params: stored }), lib, undefined),
      ).toEqual({});
      expect(warnings[0]).toContain(
        "the stored behavior params cannot be read",
      );
    }
  });

  test("checks against the selection that runs", () => {
    const { lib, checked } = library({ a: {}, b: {} });
    restoreBehaviorParams(row({ behavior_params: '{"a":{}}' }), lib, ["b"]);
    expect((checked[0] as unknown[])[0]).toEqual(["b"]);
  });
});

describe("preserveOmittedInit", () => {
  const init = (o: Record<string, unknown>) =>
    o as unknown as ChargePointInitOptions;

  test("an omitted field keeps the existing value", () => {
    const out = preserveOmittedInit(
      init({
        securityProfile: 2,
        authorizationKey: "k",
        cpoName: "CPO",
        tlsCaPath: "/ca",
        labels: { a: "1" },
        behaviors: ["x"],
        txUpdatedMeterValues: false,
        capabilityProfile: { disabledActions: ["A"] },
      }),
      init({ cpId: "CP1" }),
    );
    expect(out).toMatchObject({
      cpId: "CP1",
      securityProfile: 2,
      authorizationKey: "k",
      cpoName: "CPO",
      tlsCaPath: "/ca",
      labels: { a: "1" },
      behaviors: ["x"],
      txUpdatedMeterValues: false,
      capabilityProfile: { disabledActions: ["A"] },
    });
  });

  test("a given field wins, and {} / [] / false are given values", () => {
    const out = preserveOmittedInit(
      init({ labels: { a: "1" }, behaviors: ["x"], emptyMeterValues: true }),
      init({ labels: {}, behaviors: [], emptyMeterValues: false }),
    );
    expect(out.labels).toEqual({});
    expect(out.behaviors).toEqual([]);
    expect(out.emptyMeterValues).toBe(false);
  });

  test("TLS options merge field by field", () => {
    const out = preserveOmittedInit(
      init({ tls: { ca: "OLDCA", cert: "OLDCERT" } }),
      init({ tls: { cert: "NEWCERT" } }),
    );
    expect(out.tls).toEqual({ ca: "OLDCA", cert: "NEWCERT" });
  });

  test("no TLS in the update keeps the old object itself", () => {
    const tls = { ca: "CA" };
    expect(preserveOmittedInit(init({ tls }), init({})).tls).toBe(tls as never);
  });
});

describe("mergeTlsOptions", () => {
  test("the new fields win over the old, and a missing old is fine", () => {
    expect(
      mergeTlsOptions({ ca: "a", key: "k" } as never, { key: "k2" } as never),
    ).toEqual({
      ca: "a",
      key: "k2",
    } as never);
    expect(mergeTlsOptions(undefined, { ca: "a" } as never)).toEqual({
      ca: "a",
    } as never);
  });
});
