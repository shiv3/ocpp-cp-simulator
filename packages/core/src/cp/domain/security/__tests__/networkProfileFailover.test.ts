import { describe, expect, it } from "vitest";
import {
  NetworkProfileFailover,
  networkPriorityProblem,
  parseNetworkPriority,
  usableNetworkProfiles,
  type FailoverEntry,
} from "../networkProfileFailover";
import {
  NetworkProfileStore,
  type NetworkConnectionProfile,
} from "../networkProfiles";

// B09 / B10: which stored profile each connection attempt uses.

const profile = (
  over: Partial<NetworkConnectionProfile> = {},
): NetworkConnectionProfile => ({
  ocppVersion: "OCPP201",
  ocppTransport: "JSON",
  ocppCsmsUrl: "wss://one.example/ocpp",
  messageTimeout: 30,
  securityProfile: 2,
  ocppInterface: "Wired0",
  ...over,
});

const entry = (slot: number, url: string): FailoverEntry => ({
  slot,
  profile: profile({ ocppCsmsUrl: url }),
});

describe("parseNetworkPriority", () => {
  it("reads an ordered list of distinct slots", () => {
    expect(parseNetworkPriority("")).toEqual([]);
    expect(parseNetworkPriority("1,0")).toEqual([1, 0]);
    expect(parseNetworkPriority("2, 0")).toEqual([2, 0]);
  });
  it("refuses a repeat, a non-slot and a gap", () => {
    expect(parseNetworkPriority("1,1")).toBeUndefined();
    expect(parseNetworkPriority("a")).toBeUndefined();
    expect(parseNetworkPriority("10")).toBeUndefined();
    expect(parseNetworkPriority("1,,0")).toBeUndefined();
  });
});

describe("networkPriorityProblem (B10.FR.02)", () => {
  const store = new NetworkProfileStore();
  store.set(1, profile());
  it("names the slot that holds no profile", () => {
    expect(networkPriorityProblem("1", store)).toBeUndefined();
    expect(networkPriorityProblem("1,0", store)).toMatch(
      /configurationSlot 0 holds no/,
    );
    expect(networkPriorityProblem("x", store)).toMatch(/comma separated/);
    expect(networkPriorityProblem("", store)).toBeUndefined();
  });
});

describe("usableNetworkProfiles", () => {
  const base = {
    ocppVersion: "OCPP-2.0.1",
    currentSecurityProfile: 2,
    allowSecurityProfileDowngrade: false,
  };
  it("skips empty slots, other versions and a security downgrade", () => {
    const store = new NetworkProfileStore();
    store.set(0, profile());
    store.set(1, profile({ ocppVersion: "OCPP21" }));
    store.set(2, profile({ securityProfile: 1, ocppCsmsUrl: "ws://h/ocpp" }));
    store.set(3, profile({ ocppVersion: undefined }));
    const { entries, skipped } = usableNetworkProfiles({
      ...base,
      priority: [4, 1, 2, 0, 3],
      store,
    });
    expect(entries.map((e) => e.slot)).toEqual([0, 3]);
    expect(skipped.map((s) => s.slot)).toEqual([4, 1, 2]);
    expect(skipped[1]!.reason).toMatch(/OCPP21/);
    expect(skipped[2]!.reason).toMatch(/NoSecurityDowngrade/);
  });
  it("allows 3 to 2 only with AllowSecurityProfileDowngrade (B09.FR.04)", () => {
    const store = new NetworkProfileStore();
    store.set(0, profile({ securityProfile: 2 }));
    const input = { ...base, currentSecurityProfile: 3, priority: [0], store };
    expect(usableNetworkProfiles(input).entries).toHaveLength(0);
    expect(
      usableNetworkProfiles({ ...input, allowSecurityProfileDowngrade: true })
        .entries,
    ).toHaveLength(1);
  });
});

describe("NetworkProfileFailover (B10.FR.03, .04, .07-.09)", () => {
  const entries = [entry(1, "wss://b/"), entry(0, "wss://a/")];

  it("starts at the first entry and gives each entry its attempts", () => {
    const pool = new NetworkProfileFailover(entries, 2);
    const urls: string[] = [];
    for (let i = 0; i < 6; i++) {
      urls.push(pool.next());
      pool.onFailure();
    }
    expect(urls).toEqual([
      "wss://b/",
      "wss://b/",
      "wss://a/",
      "wss://a/",
      "wss://b/", // all entries failed: start again, never stop (FR.08/09)
      "wss://b/",
    ]);
  });

  it("retries the entry that connected first after a loss (FR.07)", () => {
    const pool = new NetworkProfileFailover(entries, 2);
    pool.next();
    pool.onFailure();
    pool.next();
    pool.onFailure(); // slot 1 used up
    expect(pool.next()).toBe("wss://a/");
    pool.onSuccess();
    pool.onFailure(); // the connection drops
    expect(pool.next()).toBe("wss://a/");
    pool.onSuccess(); // reconnected: attempts start over
    pool.onFailure();
    expect(pool.next()).toBe("wss://a/");
    pool.onFailure();
    expect(pool.next()).toBe("wss://b/");
  });

  it("reports the switch to a different slot (FR.10)", () => {
    const connected: Array<[number, number | null]> = [];
    const pool = new NetworkProfileFailover(
      entries,
      1,
      { onConnected: (e, previous) => connected.push([e.slot, previous]) },
      0,
    );
    pool.next();
    pool.onFailure();
    pool.next();
    pool.onSuccess();
    expect(connected).toEqual([[0, 0]]);
    const other = new NetworkProfileFailover(
      entries,
      1,
      { onConnected: (e, previous) => connected.push([e.slot, previous]) },
      0,
    );
    other.next();
    other.onSuccess();
    expect(connected[1]).toEqual([1, 0]);
  });

  it("one attempt per entry at least, and a single entry repeats", () => {
    const pool = new NetworkProfileFailover([entry(0, "wss://a/")], 0);
    pool.next();
    pool.onFailure();
    expect(pool.next()).toBe("wss://a/");
  });

  it("needs an entry", () => {
    expect(() => new NetworkProfileFailover([], 3)).toThrow();
  });
});
