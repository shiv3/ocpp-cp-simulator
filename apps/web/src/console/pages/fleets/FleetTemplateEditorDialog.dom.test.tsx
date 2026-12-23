// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { FleetTemplate } from "@ocpp-cp-simulator/contracts/methods";
import { NEW_TEMPLATE_JSON } from "../../lib/fleetTemplates";
import FleetTemplateEditorDialog from "./FleetTemplateEditorDialog";

/**
 * #861 / #871: editing keeps the id. A text whose id is not the one being
 * edited is refused before anything is sent, because `fleet.template.save`
 * stores under whatever id the JSON has and would make a copy.
 */
let root: Root | null = null;

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  const current = root;
  if (current) await act(async () => current.unmount());
  root = null;
  document.body.replaceChildren();
});

function withId(id: string): string {
  return JSON.stringify({ ...JSON.parse(NEW_TEMPLATE_JSON), id }, null, 2);
}

async function render(
  initialText: string,
  originalId: string | undefined,
  onSave: (template: FleetTemplate) => Promise<void>,
): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <FleetTemplateEditorDialog
        initialText={initialText}
        originalId={originalId}
        onSave={onSave}
        onClose={() => {}}
      />,
    ),
  );
}

async function typeJson(text: string): Promise<void> {
  // The dialog renders in a portal under document.body.
  const textarea = document.body.querySelector("textarea")!;
  const setValue = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!;
  await act(async () => {
    setValue.call(textarea, text);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function clickSave(): Promise<void> {
  const save = Array.from(document.body.querySelectorAll("button")).find(
    (button) => button.textContent === "Save",
  )!;
  await act(async () => save.click());
}

describe("FleetTemplateEditorDialog id check (#871)", () => {
  it("refuses a changed id in edit mode and sends nothing", async () => {
    const onSave = vi.fn(async (_template: FleetTemplate) => {});
    await render(withId("fleet-a"), "fleet-a", onSave);

    await typeJson(withId("fleet-b"));
    await clickSave();

    expect(onSave).not.toHaveBeenCalled();
    const alert = document.body.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('"fleet-a"');
    expect(alert.textContent).toContain('"fleet-b"');
  });

  it("saves a text that keeps the id", async () => {
    const onSave = vi.fn(async (_template: FleetTemplate) => {});
    await render(withId("fleet-a"), "fleet-a", onSave);

    await clickSave();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0]).toMatchObject({ id: "fleet-a" });
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
  });

  it("takes any id for a new template", async () => {
    const onSave = vi.fn(async (_template: FleetTemplate) => {});
    await render(withId("fleet-new"), undefined, onSave);

    await clickSave();

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0]).toMatchObject({ id: "fleet-new" });
  });
});
