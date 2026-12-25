// @vitest-environment jsdom
import { StrictMode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeLocks } from "./fakeLocks.testHelper";

const sqlite = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("../sqlite/SqlJsDatabase", () => ({
  SqlJsDatabase: { create: sqlite.create },
}));
vi.mock("../../lib/toast", () => ({ notify: { error: vi.fn() } }));

import { DataProvider } from "./DataProvider";

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("DataProvider under React.StrictMode", () => {
  it("a single tab is the owner, not 'another tab'", async () => {
    const { locks, queued } = fakeLocks();
    vi.stubGlobal("navigator", { ...navigator, locks });
    sqlite.create.mockResolvedValue({
      flush: async () => undefined,
      close: vi.fn(),
    });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <StrictMode>
          <DataProvider modeOverride="local">
            <div data-testid="console" />
          </DataProvider>
        </StrictMode>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-testid="console"]')).not.toBeNull();
    expect(queued()).toBe(0);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
