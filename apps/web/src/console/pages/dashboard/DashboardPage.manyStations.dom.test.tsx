// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { StationSummary } from "@ocpp-cp-simulator/contracts/index";
import type { ChargePointSnapshot } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";
import type { StationSummaryHandler } from "@ocpp-cp-simulator/client/remote/StationSummarySubscription";
import { OCPPStatus } from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import { LogLevel, LogType } from "@ocpp-cp-simulator/core/cp/shared/Logger";
import {
  createFakeChargePointService,
  renderConsole,
  type FakeChargePointService,
} from "../../test/harness";

const idOf = (n: number) => `CP-${String(n).padStart(4, "0")}`;

const registered = (n: number): ChargePointSnapshot => ({
  id: idOf(n),
  status: OCPPStatus.Available,
  error: "",
  connectors: [],
});

const summary = (
  n: number,
  connector: Partial<StationSummary["connectors"][number]> = {},
): StationSummary => ({
  cpId: idOf(n),
  status: "Available",
  connected: true,
  error: "",
  heartbeat: { intervalSeconds: 300, lastSentAt: null },
  connectors: [
    {
      id: 1,
      status: "Available",
      meterValue: 0,
      soc: null,
      transactionId: null,
      ...connector,
    },
  ],
});

let unmount: (() => Promise<void>) | null = null;

async function openConsole(
  count: number,
  route: string,
): Promise<{
  service: FakeChargePointService;
  summaries: StationSummaryHandler;
}> {
  let summaries: StationSummaryHandler | null = null;
  const service = createFakeChargePointService({
    snapshots: Array.from({ length: count }, (_, i) => registered(i + 1)),
    subscribeSummaries: vi.fn((handler: StationSummaryHandler) => {
      summaries = handler;
      return () => undefined;
    }),
  } as never);
  const { root } = await renderConsole(route, { service });
  unmount = async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = "";
  };
  await act(async () => {
    for (const handler of service.__handlers.subscribeRegistry) {
      handler({
        type: "snapshot",
        cps: Array.from({ length: count }, (_, i) => registered(i + 1)),
      } as never);
    }
  });
  return {
    service,
    get summaries() {
      if (!summaries) throw new Error("nobody follows the summaries");
      return summaries;
    },
  };
}

const rows = () =>
  [...document.querySelectorAll<HTMLElement>("[data-cp-id]")].map(
    (row) => row.dataset.cpId,
  );
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;
const text = (testId: string) =>
  document.querySelector(`[data-testid="${testId}"]`)?.textContent;

describe("the console with many charge points", () => {
  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterEach(async () => {
    await unmount?.();
    unmount = null;
  });

  it("lists them from one subscription, a hundred at a time", async () => {
    const opened = await openConsole(250, "/");
    await act(async () => {
      opened.summaries.changed(
        Array.from({ length: 250 }, (_, i) => summary(i + 1)),
      );
    });
    // Neither the list nor the log follows the charge points one by one.
    expect(opened.service.subscribe).not.toHaveBeenCalled();
    expect(opened.service.listScenarios).not.toHaveBeenCalled();
    expect(rows()).toHaveLength(100);
    expect(rows()[0]).toBe("CP-0001");
    expect(text("cp-list-count")).toContain("250");
    expect(text("pager-position")).toBe("Page 1 of 3");
    const scrollIntoView = vi.fn();
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      await act(async () => button("Next").click());
      await act(async () => button("Next").click());
    } finally {
      Element.prototype.scrollIntoView = before;
    }
    // Each page starts at its top, not where the buttons were.
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ block: "start" });
    expect(rows()).toHaveLength(50);
    expect(rows()[0]).toBe("CP-0201");
  });

  it("filters across all pages and shows what changed", async () => {
    const opened = await openConsole(250, "/?status=Charging");
    await act(async () => {
      opened.summaries.changed(
        Array.from({ length: 250 }, (_, i) => summary(i + 1)),
      );
    });
    expect(rows()).toEqual([]);
    await act(async () => {
      opened.summaries.changed([
        summary(240, {
          status: "Charging",
          transactionId: 77,
          run: {
            state: "waiting",
            name: "Night",
            waitingFor: "RemoteStopTransaction",
          },
        }),
      ]);
    });
    expect(rows()).toEqual(["CP-0240"]);
    expect(document.body.textContent).toContain("77");
    expect(document.body.textContent).toContain("RemoteStopTransaction");
    expect(document.querySelector('[data-testid="pager-position"]')).toBeNull();
  });

  it("opens the page of the charge point in the link", async () => {
    const opened = await openConsole(250, "/?cp=CP-0150");
    await act(async () => {
      opened.summaries.changed(
        Array.from({ length: 250 }, (_, i) => summary(i + 1)),
      );
    });
    expect(text("pager-position")).toBe("Page 2 of 3");
    expect(rows()).toContain("CP-0150");
  });

  it("follows each charge point when the daemon has no summaries", async () => {
    const opened = await openConsole(3, "/");
    opened.service.subscribe = vi.fn(opened.service.subscribe);
    await act(async () => opened.summaries.unsupported());
    expect(
      new Set(vi.mocked(opened.service.subscribe).mock.calls.map(([id]) => id)),
    ).toEqual(new Set([idOf(1), idOf(2), idOf(3)]));
  });

  it("collects the log of the selected charge points only", async () => {
    const { service } = await openConsole(250, "/logs?cp=CP-0007");
    expect([...service.__handlers.subscribe.keys()]).toEqual(["CP-0007"]);
    await act(async () => {
      for (const handler of service.__handlers.subscribe.get("CP-0007")!) {
        handler({
          type: "log",
          entry: {
            timestamp: new Date(),
            level: LogLevel.INFO,
            type: LogType.GENERAL,
            message: "a line of seven",
          },
        });
      }
    });
    expect(document.body.textContent).toContain("a line of seven");
    expect(document.body.textContent).toContain("Following: CP-0007");
  });
});
