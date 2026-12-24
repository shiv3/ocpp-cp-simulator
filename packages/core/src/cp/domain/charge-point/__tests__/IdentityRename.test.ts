import { stationStoreWith } from "../../persistence/noDatabaseRepositories";
import { describe, expect, it, vi } from "vitest";

import { VirtualClock } from "../../../shared/clock";
import { Logger } from "../../../shared/Logger";
import type { Outbox } from "../../transport/Outbox";
import type { ConfigurationOverrideRepository } from "../../persistence/ConfigurationOverrideRepository";
import { ConfigurationStore } from "../ConfigurationStore";
import { IdentityRename } from "../IdentityRename";
import {
  CHARGE_POINT_IDENTITY_MAX_LENGTH,
  identityRenameTimings,
  type IdentityRenameHost,
} from "../chargePointIdentity";

function memoryOverrides(): ConfigurationOverrideRepository {
  const rows = new Map<string, string>();
  return {
    loadAll: () => [...rows].map(([key, value]) => ({ key, value })),
    get: (key) => rows.get(key) ?? null,
    save: (key, value) => void rows.set(key, value),
  };
}

function setup(
  opts: { unsettled?: () => boolean; taken?: string[]; accepts?: boolean } = {},
) {
  const clock = new VirtualClock();
  const configuration = new ConfigurationStore(
    [
      {
        key: {
          name: "ChargePointIdentity",
          required: false,
          readonly: false,
          type: "string",
        },
        value: "CP-1",
      },
    ],
    stationStoreWith({ configuration: memoryOverrides() }),
  );
  const outbox = {
    hasUnsettledMessages: () => opts.unsettled?.() ?? false,
  } as unknown as Outbox;
  const rename = new IdentityRename({
    id: () => "CP-1",
    clock: () => clock,
    configuration: () => configuration,
    logger: () => new Logger(),
    outbox: () => outbox,
  });
  const applyAtReboot = vi.fn(() => opts.accepts ?? true);
  const host: IdentityRenameHost = {
    isTaken: (id) => (opts.taken ?? []).includes(id),
    applyAtReboot,
  };
  return { clock, configuration, rename, host, applyAtReboot };
}

describe("ChargePointIdentity change (#924)", () => {
  it("is Rejected, and read-only, until a host can rename the station", () => {
    const { configuration } = setup();
    expect(
      configuration.changeInterceptors.isReadOnlyOnThisHost(
        "ChargePointIdentity",
      ),
    ).toBe(true);
    expect(configuration.applyChange("ChargePointIdentity", "CP-2")).toBe(
      "Rejected",
    );
  });

  it("answers RebootRequired for a new valid identity and keeps reporting the active one", () => {
    const { configuration, rename, host } = setup();
    rename.enable(host);
    expect(
      configuration.changeInterceptors.isReadOnlyOnThisHost(
        "ChargePointIdentity",
      ),
    ).toBe(false);
    expect(configuration.applyChange("ChargePointIdentity", "CP-2")).toBe(
      "RebootRequired",
    );
    expect(rename.pendingIdentity).toBe("CP-2");
    expect(configuration.getString("ChargePointIdentity")).toBe("CP-1");
  });

  it("Rejects an empty, over-long or unsafe identity and one another station uses", () => {
    const { configuration, rename, host } = setup({ taken: ["CP-9"] });
    rename.enable(host);
    for (const bad of [
      "",
      "x".repeat(CHARGE_POINT_IDENTITY_MAX_LENGTH + 1),
      "has space",
      "a/b",
      "CP-9",
    ]) {
      expect(configuration.applyChange("ChargePointIdentity", bad)).toBe(
        "Rejected",
      );
    }
    expect(rename.pendingIdentity).toBeNull();
  });

  it("takes an identity of exactly the maximum length", () => {
    const { configuration, rename, host } = setup();
    rename.enable(host);
    expect(
      configuration.applyChange(
        "ChargePointIdentity",
        "x".repeat(CHARGE_POINT_IDENTITY_MAX_LENGTH),
      ),
    ).toBe("RebootRequired");
  });

  it("writing the active identity back cancels a pending rename (last write wins)", () => {
    const { configuration, rename, host } = setup();
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    expect(configuration.applyChange("ChargePointIdentity", "CP-1")).toBe(
      "Accepted",
    );
    expect(rename.pendingIdentity).toBeNull();
  });
});

describe("IdentityRename.applyPendingAtReboot", () => {
  it("does nothing without a host or without a pending identity", () => {
    const { rename, host } = setup();
    const reboot = vi.fn();
    expect(rename.applyPendingAtReboot(reboot)).toBe(false);
    rename.enable(host);
    expect(rename.applyPendingAtReboot(reboot)).toBe(false);
    expect(reboot).not.toHaveBeenCalled();
  });

  it("hands the station to the host at once when nothing is unsettled", () => {
    const { configuration, rename, host, applyAtReboot } = setup();
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    const reboot = vi.fn();
    expect(rename.applyPendingAtReboot(reboot)).toBe(true);
    expect(applyAtReboot).toHaveBeenCalledWith("CP-2");
    expect(reboot).not.toHaveBeenCalled();
  });

  it("drops the rename and lets the reboot go on when the host refuses", () => {
    const { configuration, rename, host } = setup({ accepts: false });
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    expect(rename.applyPendingAtReboot(vi.fn())).toBe(false);
    expect(rename.pendingIdentity).toBeNull();
  });

  it("waits for unsettled transaction messages to drain, then renames", async () => {
    let unsettled = true;
    const { clock, configuration, rename, host, applyAtReboot } = setup({
      unsettled: () => unsettled,
    });
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    const reboot = vi.fn();
    expect(rename.applyPendingAtReboot(reboot)).toBe(true);
    // A second reset while it waits does not start a second wait.
    expect(rename.applyPendingAtReboot(reboot)).toBe(true);
    await clock.advanceBy(identityRenameTimings.pollMs * 3);
    expect(applyAtReboot).not.toHaveBeenCalled();
    unsettled = false;
    await clock.advanceBy(identityRenameTimings.pollMs);
    expect(applyAtReboot).toHaveBeenCalledTimes(1);
    expect(applyAtReboot).toHaveBeenCalledWith("CP-2");
    expect(reboot).not.toHaveBeenCalled();
  });

  it("reboots as the current identity when the drain times out, and forgets the rename", async () => {
    const { clock, configuration, rename, host, applyAtReboot } = setup({
      unsettled: () => true,
    });
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    const reboot = vi.fn();
    expect(rename.applyPendingAtReboot(reboot)).toBe(true);
    await clock.advanceBy(
      identityRenameTimings.drainTimeoutMs + identityRenameTimings.pollMs,
    );
    expect(reboot).toHaveBeenCalledTimes(1);
    expect(applyAtReboot).not.toHaveBeenCalled();
    expect(rename.pendingIdentity).toBeNull();
  });

  it("reboots as the current identity when the pending rename was withdrawn while waiting", async () => {
    let unsettled = true;
    const { clock, configuration, rename, host, applyAtReboot } = setup({
      unsettled: () => unsettled,
    });
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    const reboot = vi.fn();
    rename.applyPendingAtReboot(reboot);
    configuration.applyChange("ChargePointIdentity", "CP-1");
    unsettled = false;
    await clock.advanceBy(identityRenameTimings.pollMs);
    expect(applyAtReboot).not.toHaveBeenCalled();
    expect(reboot).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the station is disposed", async () => {
    const { clock, configuration, rename, host, applyAtReboot } = setup({
      unsettled: () => true,
    });
    rename.enable(host);
    configuration.applyChange("ChargePointIdentity", "CP-2");
    const reboot = vi.fn();
    rename.applyPendingAtReboot(reboot);
    rename.stop();
    await clock.advanceBy(identityRenameTimings.drainTimeoutMs * 2);
    expect(reboot).not.toHaveBeenCalled();
    expect(applyAtReboot).not.toHaveBeenCalled();
  });
});
