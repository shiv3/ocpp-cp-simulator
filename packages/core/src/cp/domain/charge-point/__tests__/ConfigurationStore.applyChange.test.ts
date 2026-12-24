import { describe, expect, it, vi } from "vitest";

import type {
  ConfigurationOverrideRepository,
  StoredConfigurationOverride,
} from "../../persistence/ConfigurationOverrideRepository";
import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import {
  ConfigurationStore,
  type ConfigurationValue,
} from "../ConfigurationStore";

class MemoryOverrides implements ConfigurationOverrideRepository {
  readonly rows = new Map<string, string>();
  loadAll(): StoredConfigurationOverride[] {
    return [...this.rows].map(([key, value]) => ({ key, value }));
  }
  get(key: string): string | null {
    return this.rows.get(key) ?? null;
  }
  save(key: string, value: string): void {
    this.rows.set(key, value);
  }
}

const entries: ConfigurationValue[] = [
  {
    key: {
      name: "Count",
      required: false,
      readonly: false,
      type: "integer",
      min: 1,
      max: 5,
    },
    value: 3,
  },
  {
    key: { name: "Flag", required: false, readonly: false, type: "boolean" },
    value: false,
  },
  {
    key: { name: "Fixed", required: true, readonly: true, type: "integer" },
    value: 9,
  },
  {
    key: {
      name: "Mode",
      required: false,
      readonly: false,
      type: "string",
      allowed: ["A", "B"],
    },
    value: "A",
  },
  {
    key: { name: "List", required: false, readonly: false, type: "array" },
    value: [],
  },
] as ConfigurationValue[];

function store(overrides: ConfigurationOverrideRepository | null = null) {
  return new ConfigurationStore(
    structuredClone(entries),
    overrides && stationStoreWith({ configuration: overrides }),
  );
}

// OCPP 1.6 §5.3 ChangeConfiguration: Accepted, Rejected, RebootRequired,
// NotSupported ("Configuration key is not supported").
describe("ConfigurationStore.applyChange (1.6 §5.3)", () => {
  it("answers NotSupported for a key the station does not have", () => {
    expect(store().applyChange("NoSuchKey", "1")).toBe("NotSupported");
  });

  it("answers Rejected for a read-only key and leaves the value alone", () => {
    const s = store();
    expect(s.applyChange("Fixed", "1")).toBe("Rejected");
    expect(s.getInteger("Fixed")).toBe(9);
  });

  it("answers Rejected for a value that does not parse as the key's type", () => {
    const s = store();
    expect(s.applyChange("Count", "two")).toBe("Rejected");
    expect(s.applyChange("Count", "2.5")).toBe("Rejected");
    expect(s.applyChange("Flag", "maybe")).toBe("Rejected");
    expect(s.getInteger("Count")).toBe(3);
    expect(s.getBoolean("Flag")).toBe(false);
  });

  it("answers Rejected outside the allowed range or list", () => {
    const s = store();
    expect(s.applyChange("Count", "0")).toBe("Rejected");
    expect(s.applyChange("Count", "6")).toBe("Rejected");
    expect(s.applyChange("Mode", "C")).toBe("Rejected");
    expect(s.getInteger("Count")).toBe(3);
    expect(s.getString("Mode")).toBe("A");
  });

  it("accepts an in-range value, stores it and tells listeners once", () => {
    const s = store();
    const seen: Array<[string, unknown]> = [];
    s.onChange((k, v) => seen.push([k, v]));
    expect(s.applyChange("Count", "5")).toBe("Accepted");
    expect(s.getInteger("Count")).toBe(5);
    expect(s.applyChange("Mode", "B")).toBe("Accepted");
    expect(seen).toEqual([
      ["Count", 5],
      ["Mode", "B"],
    ]);
  });

  it("does not notify listeners for a rejected change", () => {
    const s = store();
    const listener = vi.fn();
    s.onChange(listener);
    s.applyChange("Count", "99");
    s.applyChange("NoSuchKey", "1");
    s.applyChange("Fixed", "1");
    expect(listener).not.toHaveBeenCalled();
  });

  it("stops notifying a listener after it unsubscribes", () => {
    const s = store();
    const listener = vi.fn();
    const off = s.onChange(listener);
    off();
    s.applyChange("Count", "2");
    expect(listener).not.toHaveBeenCalled();
  });

  it("keeps changing values when a listener throws", () => {
    const s = store();
    vi.spyOn(console, "error").mockImplementation(() => {});
    s.onChange(() => {
      throw new Error("boom");
    });
    expect(s.applyChange("Count", "4")).toBe("Accepted");
    expect(s.getInteger("Count")).toBe(4);
  });

  it("parses a comma-separated value for an array key (§5.3 CSL)", () => {
    const s = store();
    expect(s.applyChange("List", "a, b")).toBe("Accepted");
    expect(s.getArray("List")).toEqual(["a", "b"]);
  });

  it("answers RebootRequired for SecurityProfile when no transport guard is installed", () => {
    const s = new ConfigurationStore([
      {
        key: {
          name: "SecurityProfile",
          required: false,
          readonly: false,
          type: "integer",
        },
        value: 0,
      },
    ] as ConfigurationValue[]);
    expect(s.applyChange("SecurityProfile", "1")).toBe("RebootRequired");
  });

  it("lets a change guard refuse a value, unless bypassed", () => {
    const s = store();
    s.setChangeGuard("Count", (_current, next) => next !== 4);
    expect(s.applyChange("Count", "4")).toBe("Rejected");
    expect(s.getInteger("Count")).toBe(3);
    expect(s.applyChange("Count", "4", { bypassGuard: true })).toBe("Accepted");
    s.setChangeGuard("Count", null);
    expect(s.applyChange("Count", "3")).toBe("Accepted");
  });

  it("answers from an interceptor without storing the value", () => {
    const s = store();
    s.changeInterceptors.set("Count", () => "RebootRequired");
    expect(s.applyChange("Count", "5")).toBe("RebootRequired");
    expect(s.getInteger("Count")).toBe(3);
  });
});

describe("ConfigurationStore overrides", () => {
  it("persists an accepted change JSON-encoded and not a rejected one", () => {
    const repo = new MemoryOverrides();
    const s = store(repo);
    s.applyChange("Count", "4");
    s.applyChange("Count", "70");
    expect(repo.rows.get("Count")).toBe("4");
    expect(repo.rows.size).toBe(1);
  });

  it("restores a stored override at construction", () => {
    const repo = new MemoryOverrides();
    repo.save("Count", "5");
    repo.save("Flag", "true");
    const s = store(repo);
    expect(s.getInteger("Count")).toBe(5);
    expect(s.getBoolean("Flag")).toBe(true);
  });

  it("ignores stored overrides for unknown keys, read-only keys, wrong types, out-of-range values and bad JSON", () => {
    const repo = new MemoryOverrides();
    repo.save("Obsolete", "1");
    repo.save("Fixed", "1");
    repo.save("Count", '"three"');
    repo.save("Flag", "{not json");
    repo.save("Mode", '"C"');
    const s = store(repo);
    expect(s.getInteger("Fixed")).toBe(9);
    expect(s.getInteger("Count")).toBe(3);
    expect(s.getBoolean("Flag")).toBe(false);
    expect(s.getString("Mode")).toBe("A");
    expect(s.get("Obsolete")).toBeUndefined();
  });

  it("keeps working when the repository throws", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: ConfigurationOverrideRepository = {
      loadAll: () => {
        throw new Error("db down");
      },
      get: () => {
        throw new Error("db down");
      },
      save: () => {
        throw new Error("db down");
      },
    };
    const s = store(broken);
    expect(s.applyChange("Count", "2")).toBe("Accepted");
    expect(s.getInteger("Count")).toBe(2);
  });
});

describe("ConfigurationStore.setRuntimeValue", () => {
  it("writes a read-only key without persisting and tells listeners only on a change", () => {
    const repo = new MemoryOverrides();
    const s = store(repo);
    const listener = vi.fn();
    s.onChange(listener);
    expect(s.setRuntimeValue("Fixed", 10)).toBe(true);
    expect(s.setRuntimeValue("Fixed", 10)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(s.getInteger("Fixed")).toBe(10);
    expect(repo.rows.size).toBe(0);
  });

  it("refuses an unknown key or a value of the wrong type", () => {
    const s = store();
    expect(s.setRuntimeValue("NoSuchKey", 1)).toBe(false);
    expect(s.setRuntimeValue("Fixed", "x")).toBe(false);
  });
});
