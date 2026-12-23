import { afterEach, describe, expect, it } from "bun:test";

import { CPRegistry } from "../CPRegistry";
import { EventBus } from "../eventBus";
import { identityTaken } from "../registry/identityRename";
import { RESERVED_CP_IDS } from "../registry/newCpId";
import { classifyFacadeError } from "../rpc/facadeErrors";

/**
 * A new charge point cannot take an id longer than the event envelope's
 * `cpId` (256), nor a socket.io room name the event stream reserves.
 */

const registries: CPRegistry[] = [];
afterEach(() => {
  while (registries.length > 0) registries.pop()?.shutdownAll();
});

const INIT = {
  wsUrl: "ws://127.0.0.1:65534/never",
  connectors: 1,
  vendor: "V",
  model: "M",
  basicAuth: null,
} as const;

function registry(): CPRegistry {
  const r = new CPRegistry(new EventBus(), null);
  registries.push(r);
  return r;
}

describe("ids a new charge point cannot take", () => {
  it("refuses an id over 256 characters, accepts one of 256", () => {
    const r = registry();
    expect(() =>
      r.create({ cpId: "x".repeat(257), ...INIT }, { seedDefault: false }),
    ).toThrow("longer than 256");
    expect(r.list()).toEqual([]);
    r.create({ cpId: "x".repeat(256), ...INIT }, { seedDefault: false });
    expect(r.list()).toEqual(["x".repeat(256)]);
  });

  it("refuses every reserved room name", () => {
    const r = registry();
    for (const cpId of RESERVED_CP_IDS) {
      expect(() => r.create({ cpId, ...INIT }, { seedDefault: false })).toThrow(
        "reserved",
      );
    }
    expect(r.list()).toEqual([]);
  });

  it("answers the refusal as invalid_params with the reason", () => {
    const r = registry();
    let error: unknown;
    try {
      r.create({ cpId: "registry", ...INIT }, { seedDefault: false });
    } catch (err) {
      error = err;
    }
    const failure = classifyFacadeError(error);
    expect(failure?.code).toBe("invalid_params");
    expect(failure?.message).toContain("reserved");
  });

  it("a rename cannot take a reserved name either", () => {
    const r = registry();
    const ctx = (
      r as unknown as {
        identityRenameContext(): Parameters<typeof identityTaken>[0];
      }
    ).identityRenameContext();
    expect(identityTaken(ctx, "registry")).toBe(true);
    expect(identityTaken(ctx, "free-id")).toBe(false);
  });
});
