import { describe, expect, it } from "vitest";
import { OCPPStatus } from "../../types/OcppTypes";
import { AcknowledgedStatuses } from "../AcknowledgedStatuses";

describe("AcknowledgedStatuses", () => {
  it("knows what was answered, as the 2.x wire carries it, until the next boot", () => {
    const known = new AcknowledgedStatuses();
    expect(known.includes(1, OCPPStatus.Available)).toBe(false);

    known.note(1, OCPPStatus.Preparing);
    expect(known.includes(1, OCPPStatus.Charging)).toBe(true);
    expect(known.includes(1, OCPPStatus.Available)).toBe(false);
    expect(known.includes(2, OCPPStatus.Preparing)).toBe(false);

    known.clear();
    expect(known.includes(1, OCPPStatus.Preparing)).toBe(false);
  });
});
