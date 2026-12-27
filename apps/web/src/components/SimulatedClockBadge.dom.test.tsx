// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import "../i18n";
import SimulatedClockBadge from "./SimulatedClockBadge";
import { DataContext } from "../data/providers/DataProvider";

const stepped = {
  kind: "stepped",
  scale: 1,
  now: "2031-02-03T05:00:00.000Z",
  wallNow: "2026-12-27T00:00:00.000Z",
  origin: "2031-02-03T04:00:00.000Z",
  nextDueAt: null,
  pendingTimers: 0,
} as const;

function renderWith(getClock: (() => Promise<unknown>) | undefined) {
  const service = { getClock } as never;
  return render(
    <DataContext.Provider value={{ chargePointService: service } as never}>
      <SimulatedClockBadge />
    </DataContext.Provider>,
  );
}

describe("SimulatedClockBadge", () => {
  it("shows the stepped time and that it is driven externally", async () => {
    renderWith(vi.fn(async () => stepped));
    const badge = await screen.findByTestId("simulated-clock");
    expect(badge.textContent).toContain("2031-02-03 05:00:00Z");
    expect(badge.textContent).toContain("driven externally");
  });

  it("shows nothing on the platform clock or without a daemon", async () => {
    const { container } = renderWith(
      vi.fn(async () => ({ ...stepped, kind: "real" })),
    );
    await Promise.resolve();
    expect(container.textContent).toBe("");
    const local = renderWith(undefined);
    expect(local.container.textContent).toBe("");
  });
});
