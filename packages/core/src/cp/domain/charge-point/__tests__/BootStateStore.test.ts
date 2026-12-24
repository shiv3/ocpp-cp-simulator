import { describe, expect, it } from "vitest";
import { StationState } from "../../services/StationState";
import { BootStateStore } from "../BootLifecycle";

describe("BootStateStore window", () => {
  it("starts with the initial facts and no slice", () => {
    const station = new StationState();
    const store = new BootStateStore(station);
    expect(store.bootAccepted).toBe(false);
    expect(store.bootReason).toBe("PowerUp");
    expect(store.bootedWith).toBeNull();
    expect(store.bootSentFingerprint).toBeNull();
    expect(store.bootUnanswered).toBe(false);
    expect(station.document().registration).toBeUndefined();
  });

  it("writes into the document and reads from it, keeping no copy", () => {
    const station = new StationState();
    const store = new BootStateStore(station);
    store.bootAccepted = true;
    store.bootReason = "RemoteReset";
    store.bootSentFingerprint = "{}";
    expect(station.document().registration).toEqual({
      accepted: true,
      reason: "RemoteReset",
      sentFingerprint: "{}",
    });
    const other = new StationState();
    other.put("registration", { unanswered: true });
    const second = new BootStateStore(other);
    expect(second.bootUnanswered).toBe(true);
    expect(store.bootUnanswered).toBe(false);
  });

  it("leaves the document when the facts are initial again", () => {
    const station = new StationState();
    const store = new BootStateStore(station);
    store.bootAccepted = true;
    store.bootAccepted = false;
    expect("registration" in station.document()).toBe(false);
  });

  it("is not stored: a new station starts unbooted", () => {
    const store = new BootStateStore(new StationState());
    store.bootAccepted = true;
    expect(new BootStateStore(new StationState()).bootAccepted).toBe(false);
  });
});
