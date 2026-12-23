// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConnectionProbeResult } from "@ocpp-cp-simulator/contracts/connectionProbe";
import { mockReactFlow } from "../test/setup.dom";
import { defaultChargePointConfig } from "./chargePointConfig";
import type { ChargePointConfig } from "./chargePointConfig";
import { ProbeConnection } from "./ProbeConnection";
import { toProbeParams } from "./probeConnectionParams";

mockReactFlow();

const refused: ConnectionProbeResult = {
  ok: false,
  code: "credentials_refused",
  stage: "upgrade",
  url: "wss://csms.example.com/ocpp/CP-1",
  message: "The CSMS answered 401 to the upgrade.",
  hint: "Check the Basic Auth user and password.",
  httpStatus: 401,
  offeredSubprotocols: ["ocpp1.6"],
  durationMs: 20,
  warnings: [],
};

const config = (over: Partial<ChargePointConfig> = {}): ChargePointConfig => ({
  ...defaultChargePointConfig,
  cpId: "CP-1",
  wsURL: "wss://csms.example.com/ocpp",
  ...over,
});

let root: Root | undefined;
let container: HTMLElement | undefined;

async function render(
  props: Parameters<typeof ProbeConnection>[0],
): Promise<HTMLElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<ProbeConnection {...props} />);
  });
  return container;
}

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = container = undefined;
});

const button = (c: HTMLElement) => c.querySelector("button")!;

describe("ProbeConnection (#1132)", () => {
  it("probes with the form's values and shows stage, verdict and message, never the secret", async () => {
    const secret = "s3cret-pass";
    const cfg = config({
      basicAuthEnabled: true,
      basicAuthUsername: "u",
      basicAuthPassword: secret,
    });
    const onProbe = vi.fn(async () => refused);
    const c = await render({ mode: "remote", config: cfg, onProbe });
    await act(async () => button(c).click());

    expect(onProbe).toHaveBeenCalledWith(cfg);
    const text = c.querySelector("[data-testid=probe-verdict]")!.textContent!;
    expect(text).toContain("Not connected");
    expect(text).toContain("WebSocket upgrade");
    expect(text).toContain("credentials_refused");
    expect(text).toContain("401");
    expect(text).toContain("Check the Basic Auth user and password.");
    expect(c.textContent).not.toContain(secret);
  });

  it("is disabled with a reason in Local mode and never calls the probe", async () => {
    const onProbe = vi.fn();
    const c = await render({ mode: "local", config: config(), onProbe });
    expect(button(c).disabled).toBe(true);
    expect(c.textContent).toContain("Remote mode only");
    await act(async () => button(c).click());
    expect(onProbe).not.toHaveBeenCalled();
  });

  it("is disabled for SOAP versions", async () => {
    const onProbe = vi.fn();
    const c = await render({
      mode: "remote",
      config: config({ ocppVersion: "OCPP-1.6S" }),
      onProbe,
    });
    expect(button(c).disabled).toBe(true);
    expect(c.textContent).toContain("SOAP");
  });

  it("shows a failed call as an alert", async () => {
    const onProbe = vi.fn(async () => {
      throw new Error("method not found");
    });
    const c = await render({ mode: "remote", config: config(), onProbe });
    await act(async () => button(c).click());
    expect(c.querySelector("[role=alert]")!.textContent).toContain(
      "method not found",
    );
  });

  it("drops the verdict when a connection field changes", async () => {
    const onProbe = vi.fn(async () => refused);
    const c = await render({ mode: "remote", config: config(), onProbe });
    await act(async () => button(c).click());
    expect(c.querySelector("[data-testid=probe-verdict]")).not.toBeNull();
    await act(async () => {
      root!.render(
        <ProbeConnection
          mode="remote"
          config={config({ wsURL: "wss://other.example.com/ocpp" })}
          onProbe={onProbe}
        />,
      );
    });
    expect(c.querySelector("[data-testid=probe-verdict]")).toBeNull();
  });
});

describe("toProbeParams", () => {
  it("carries only connection fields", () => {
    const p = toProbeParams(
      config({
        securityProfile: 2,
        authorizationKey: "k",
        chargePointVendor: "V",
      }),
    );
    expect(p).toMatchObject({
      cpId: "CP-1",
      wsUrl: "wss://csms.example.com/ocpp",
      securityProfile: 2,
      authorizationKey: "k",
      basicAuth: null,
    });
    expect(p).not.toHaveProperty("vendor");
  });
});
