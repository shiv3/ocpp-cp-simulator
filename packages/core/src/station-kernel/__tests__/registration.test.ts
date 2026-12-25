import { describe, expect, it } from "vitest";
import {
  changeRegistration,
  INITIAL_REGISTRATION,
  registrationFacts,
} from "../registration";

describe("registration slice", () => {
  it("has initial facts while absent", () => {
    expect(registrationFacts(undefined)).toEqual(INITIAL_REGISTRATION);
  });

  it("stays absent while every fact is initial", () => {
    expect(changeRegistration(undefined, {})).toBeUndefined();
    expect(
      changeRegistration(undefined, { accepted: false, reason: "PowerUp" }),
    ).toBeUndefined();
  });

  it("keeps only the facts that differ", () => {
    const s = changeRegistration(undefined, {
      accepted: true,
      bootedWith: "{}",
    });
    expect(s).toEqual({ accepted: true, bootedWith: "{}" });
  });

  it("drops back to absent when the last fact returns to initial", () => {
    const s = changeRegistration(undefined, { unanswered: true });
    expect(changeRegistration(s, { unanswered: false })).toBeUndefined();
  });

  it("round trips through JSON", () => {
    const s = changeRegistration(undefined, {
      accepted: true,
      reason: "RemoteReset",
      bootedWith: '{"a":1}',
      sentFingerprint: '{"a":1}',
      unanswered: true,
    });
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    expect(registrationFacts(JSON.parse(JSON.stringify(s)))).toEqual({
      accepted: true,
      pending: false,
      reason: "RemoteReset",
      bootedWith: '{"a":1}',
      sentFingerprint: '{"a":1}',
      unanswered: true,
    });
  });

  it("keeps a Pending answer until it is replaced", () => {
    const s = changeRegistration(undefined, { pending: true });
    expect(s).toEqual({ pending: true });
    expect(registrationFacts(s).accepted).toBe(false);
    expect(changeRegistration(s, { pending: false })).toBeUndefined();
  });

  it("does not change its input", () => {
    const s = changeRegistration(undefined, { accepted: true });
    const copy = JSON.stringify(s);
    changeRegistration(s, { reason: "Triggered" });
    expect(JSON.stringify(s)).toBe(copy);
  });
});
