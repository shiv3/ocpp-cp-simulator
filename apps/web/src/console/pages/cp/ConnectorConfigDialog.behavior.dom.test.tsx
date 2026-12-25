// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ChargePoint } from "@ocpp-cp-simulator/core/cp/domain/charge-point/ChargePoint";
import {
  DefaultBootNotification,
  OCPPStatus,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { LocalChargePointService } from "../../../data/local/LocalChargePointService";
import { DataContext } from "../../../data/providers/DataProvider";
import ConnectorConfigDialog from "./ConnectorConfigDialog";

/**
 * #835: the Config dialog's Charging behavior select sets, replaces and
 * removes a vehicle behavior preset, and keeps one set elsewhere untouched.
 * Driven through a real service and connector, so the merge is the real one.
 */

let root: Root | null = null;
let service: LocalChargePointService | null = null;

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) {
    const current = root;
    await act(async () => current.unmount());
    root = null;
  }
  await service?.syncLocalChargePoints([]).catch(() => undefined);
  service = null;
  document.body.innerHTML = "";
});

async function flush(hops = 6) {
  for (let i = 0; i < hops; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

async function setup() {
  service = new LocalChargePointService(null);
  await service.syncLocalChargePoints([
    {
      id: "CP-1",
      connectorNumber: 1,
      bootNotification: DefaultBootNotification,
      wsUrl: "ws://127.0.0.1:1/ocpp/",
      basicAuth: null,
      autoMeterValueSetting: null,
      ocppVersion: "OCPP-1.6J",
    },
  ]);
  const chargePoint = service.getLocalChargePoint("CP-1") as ChargePoint;
  return chargePoint.getConnector(1)!;
}

/** Opens the dialog on the connector's current settings, as the card does. */
async function openDialog(evSettings: ReturnType<typeof Object>) {
  if (root) {
    const current = root;
    await act(async () => current.unmount());
  }
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root!.render(
      <DataContext.Provider
        value={{
          mode: "local",
          serverUrl: "",
          defaultEvSettings: null,
          setDefaultEvSettings: () => {},
          chargePointService: service!,
        }}
      >
        <ConnectorConfigDialog
          cpId="CP-1"
          connectorId={1}
          open
          onOpenChange={() => {}}
          initialTab="ev"
          status={OCPPStatus.Available}
          evSettings={evSettings}
          liveAutoMeter={null}
        />
      </DataContext.Provider>,
    ),
  );
  await flush();
  return document.body.querySelector<HTMLElement>('[role="dialog"]')!;
}

async function pick(dialog: HTMLElement, label: string) {
  const select = behaviorSelect(dialog);
  const option = Array.from(select.options).find((o) =>
    o.textContent?.startsWith(label),
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )!.set!.call(select, option.value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function save(dialog: HTMLElement) {
  const button = Array.from(dialog.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Save",
  )!;
  await act(async () => button.click());
  await flush();
}

function behaviorSelect(dialog: HTMLElement) {
  return dialog.querySelector<HTMLSelectElement>(
    'select[aria-label="Charging behavior"]',
  )!;
}

function selectedLabel(dialog: HTMLElement) {
  const select = behaviorSelect(dialog);
  return select.options[select.selectedIndex]?.textContent;
}

describe("ConnectorConfigDialog charging behavior (#835)", () => {
  it("sets a preset, shows it on reopen and removes it with None", async () => {
    const connector = await setup();
    let dialog = await openDialog(connector.evSettings);
    expect(selectedLabel(dialog)).toBe("None (asks for all it can take)");
    await pick(dialog, "Start after 15 minutes");
    await save(dialog);
    expect(connector.evSettings.vehicleBehavior).toEqual({
      preset: "delayed-15min",
    });

    dialog = await openDialog(connector.evSettings);
    expect(selectedLabel(dialog)).toBe("Start after 15 minutes");
    await pick(dialog, "None");
    await save(dialog);
    expect("vehicleBehavior" in connector.evSettings).toBe(false);
  });

  it("keeps a behavior set elsewhere when another field is saved", async () => {
    const connector = await setup();
    const policy = {
      policy: { type: "delayed" as const, delayMs: 5_000 },
      intent: { targetSoc: 70 },
    };
    connector.applyEvSettingsOverride({ vehicleBehavior: policy });
    const dialog = await openDialog(connector.evSettings);
    expect(selectedLabel(dialog)).toBe("Custom (set over the control plane)");
    const battery = dialog.querySelector<HTMLInputElement>(
      'input[aria-label="Battery (kWh)"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(battery, "64");
      battery.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await save(dialog);
    expect(connector.evSettings.batteryCapacityKwh).toBe(64);
    expect(connector.evSettings.vehicleBehavior).toEqual(policy);
  });

  it("reads a preset the dialog does not offer as Custom and keeps it", async () => {
    const connector = await setup();
    connector.applyEvSettingsOverride({
      vehicleBehavior: { preset: "departure-planned" },
    });
    const dialog = await openDialog(connector.evSettings);
    expect(selectedLabel(dialog)).toBe("Custom (set over the control plane)");
    await save(dialog);
    expect(connector.evSettings.vehicleBehavior).toEqual({
      preset: "departure-planned",
    });
  });

  it("offers every preset with a label of its own", async () => {
    const connector = await setup();
    const dialog = await openDialog(connector.evSettings);
    const labels = Array.from(behaviorSelect(dialog).options).map(
      (o) => o.textContent,
    );
    expect(labels).toEqual([
      "None (asks for all it can take)",
      "Immediate",
      "Stop asking at the target SoC",
      "Start after 15 minutes",
      "Overnight, 22:00–07:00 UTC",
      "Pause 2 min after 5 min",
      "Cut to 3.7 kW from minute 5 to 10",
    ]);
  });
});
