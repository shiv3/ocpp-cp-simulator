import { describe, expect, it } from "vitest";

import { createChargePoint } from "../../../infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../types/OcppTypes";
import { chargerCapabilitiesProblem } from "../ChargerCapabilities";
import { wireFaultsProblem, WireFaultsError } from "../wireFaults";
import { chargerCapabilitiesSchema } from "@ocpp-cp-simulator/contracts/chargerCapabilities";

const problem = (fault: unknown) => wireFaultsProblem([fault]);

describe("chargerCapabilities.faults: matchers", () => {
  it("accepts a $match matcher and refuses an unknown operator", () => {
    const fault = (match: unknown) => ({
      when: { on: "sent:StatusNotification", match },
      do: "silence",
      forMs: 10,
    });
    expect(
      problem(fault({ status: { $match: { startsWith: "Fault" } } })),
    ).toBeNull();
    expect(problem(fault({ status: { $match: { nope: 1 } } }))).toContain(
      "when.",
    );
  });
});

describe("chargerCapabilities.faults: what is refused when the station is made", () => {
  it("accepts a well-formed list", () => {
    expect(
      wireFaultsProblem([
        { when: { on: "reply:GetConfiguration" }, do: "malformedJson" },
        { when: { on: "sent:BootNotification", nth: 2 }, do: "reboot" },
        {
          when: { on: "sent:StatusNotification", match: { status: "Faulted" } },
          do: "silence",
          forMs: 60_000,
        },
        { when: { on: "dropped" }, do: "noReconnect" },
        {
          when: { on: "reply:Reset" },
          do: "dropConnection",
          forMs: 5_000,
          afterMs: 100,
          every: true,
        },
      ]),
    ).toBeNull();
  });

  it.each([
    [{ when: { on: "reply:X" }, do: "explode" }, /do explode is not one of/],
    [{ when: { on: "boot" }, do: "reboot" }, /when\.on must be/],
    [{ when: { on: "reply:X" } }, /do must be a string/],
    [{ do: "reboot" }, /when must be an object/],
    [{ when: { on: "reply:X", nth: 0 }, do: "reboot" }, /nth/],
    [{ when: { on: "dropped" }, do: "malformedJson" }, /changes a frame/],
    [
      { when: { on: "dropped", match: {} }, do: "reboot" },
      /when\.match applies/,
    ],
    [{ when: { on: "reply:X" }, do: "silence" }, /silence needs forMs/],
    [{ when: { on: "reply:X" }, do: "reboot", forMs: 5 }, /forMs applies/],
    [
      { when: { on: "reply:X" }, do: "malformedJson", afterMs: 5 },
      /afterMs applies/,
    ],
    [
      { when: { on: "dropped" }, do: "dropConnection" },
      /does not apply to a dropped/,
    ],
    [
      { when: { on: "reply:X" }, do: "reboot", extra: 1 },
      /extra is not a field/,
    ],
  ])("refuses %j", (fault, message) => {
    expect(problem(fault)).toMatch(message);
  });

  it("is reported with the path of the capabilities block", () => {
    expect(
      chargerCapabilitiesProblem({
        connectors: [],
        faults: [{ when: { on: "x" }, do: "reboot" }],
      }),
    ).toMatch(/^chargerCapabilities faults\[0\]: when\.on must be/);
  });

  it("the control-plane schema takes the block and rejects stray fields", () => {
    const ok = chargerCapabilitiesSchema.safeParse({
      connectors: [],
      faults: [{ when: { on: "reply:Reset" }, do: "reboot" }],
    });
    expect(ok.success).toBe(true);
    const bad = chargerCapabilitiesSchema.safeParse({
      connectors: [],
      faults: [{ when: { on: "reply:Reset" }, do: "reboot", nope: 1 }],
    });
    expect(bad.success).toBe(false);
  });

  it("an OCPP-J station only: a SOAP station refuses the list", () => {
    const make = (version: string) =>
      createChargePoint(
        "CP-FAULTS",
        DefaultBootNotification,
        1,
        version === "OCPP-1.6S"
          ? "http://csms.example/soap"
          : "ws://csms.example/ocpp",
        null,
        null,
        null,
        {},
        [],
        version,
        {
          chargerCapabilities: {
            connectors: [],
            faults: [{ when: { on: "reply:Reset" }, do: "reboot" }],
          },
        },
      );
    expect(() => make("OCPP-1.6S")).toThrow(WireFaultsError);
    const cp = make("OCPP-1.6J");
    cp.dispose();
  });
});
