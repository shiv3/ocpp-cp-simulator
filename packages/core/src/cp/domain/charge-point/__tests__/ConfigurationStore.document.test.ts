import { describe, expect, it } from "vitest";
import type {
  ConfigurationOverrideRepository,
  StoredConfigurationOverride,
} from "../../persistence/ConfigurationOverrideRepository";
import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import { StationState } from "../../services/StationState";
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

const intKey = (name: string, value: number): ConfigurationValue => ({
  key: { name, required: false, readonly: false, type: "integer" },
  value,
});
const initial = (): ConfigurationValue[] => [
  intKey("Zeta", 1),
  intKey("200", 2),
  intKey("100", 3),
];

describe("ConfigurationStore as a window onto the station document", () => {
  it("has no Actual value until one is set, and keeps it in the variables slice", () => {
    const station = new StationState();
    const store = new ConfigurationStore(initial(), null, station);
    expect(station.document().variables).toBeUndefined();
    expect(store.applyChange("Zeta", "7")).toBe("Accepted");
    expect(station.document().variables?.byKey["~Zeta"]).toEqual({ actual: 7 });
    expect(store.getInteger("Zeta")).toBe(7);
    expect(JSON.parse(JSON.stringify(station.document()))).toEqual(
      station.document(),
    );
  });

  it("lists in the order of the definitions whatever order the values were set in", () => {
    const store = new ConfigurationStore(initial(), null, new StationState());
    store.applyChange("100", "30");
    store.applyChange("200", "20");
    store.applyChange("Zeta", "10");
    expect(store.all().map((e) => [e.key.name, e.value])).toEqual([
      ["Zeta", 10],
      ["200", 20],
      ["100", 30],
    ]);
    expect(store.read([]).known.map((e) => e.key.name)).toEqual([
      "Zeta",
      "200",
      "100",
    ]);
  });

  it("puts a stored override back into the slice after a restart, and not before", () => {
    const rows = new MemoryOverrides();
    const first = new StationState();
    new ConfigurationStore(
      initial(),
      stationStoreWith({ configuration: rows }),
      first,
    ).applyChange("200", "9");
    expect(rows.rows.get("200")).toBe("9");
    const station = new StationState();
    const again = new ConfigurationStore(
      initial(),
      stationStoreWith({ configuration: rows }),
      station,
    );
    expect(again.getInteger("200")).toBe(9);
    expect(station.document().variables?.byKey["~200"]).toEqual({ actual: 9 });
    const fresh = new ConfigurationStore(
      initial(),
      stationStoreWith({ configuration: rows }),
      new StationState(),
    );
    expect(fresh.getInteger("Zeta")).toBe(1);
  });

  it("answers from the slice for a refused change as before: the value stays", () => {
    const station = new StationState();
    const store = new ConfigurationStore(initial(), null, station);
    expect(store.applyChange("Zeta", "x")).toBe("Rejected");
    expect(store.applyChange("Nope", "1")).toBe("NotSupported");
    expect(station.document().variables).toBeUndefined();
    expect(store.getInteger("Zeta")).toBe(1);
  });

  it("keeps a runtime value in the slice and a withdrawn runtime key out of it", () => {
    const station = new StationState();
    const store = new ConfigurationStore(initial(), null, station);
    store.defineRuntimeIntegerKey("Rt", 5);
    expect(store.setRuntimeValue("Rt", 6)).toBe(true);
    expect(store.getInteger("Rt")).toBe(6);
    expect(station.document().variables?.byKey["~Rt"]).toEqual({ derived: 6 });
    expect(store.removeRuntimeKey("Rt")).toBe(true);
    expect(station.document().variables).toBeUndefined();
    expect(store.get("Rt")).toBeUndefined();
  });

  it("takes a redefined runtime key back to its definition", () => {
    const station = new StationState();
    const store = new ConfigurationStore(initial(), null, station);
    store.defineRuntimeIntegerKey("Rt", 5);
    store.setRuntimeValue("Rt", 6);
    store.defineRuntimeIntegerKey("Rt", 8);
    expect(store.getInteger("Rt")).toBe(8);
    expect(station.document().variables).toBeUndefined();
  });
});
