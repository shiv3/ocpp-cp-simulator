import { describe, expect, it } from "bun:test";

import { parseArgs } from "../cli/parseArgs";
import { CLIChargePointService } from "../service";

/**
 * The JSON-Lines `status` answer carries `config.bootNotification`: null when
 * no override was given. `fromOptions` must not turn "none" into `{}`.
 */
const options = (extra: string[] = []) =>
  parseArgs([
    "bun",
    "main.ts",
    "--cp-id",
    "cp-status",
    "--ws-url",
    "ws://127.0.0.1:1/ocpp",
    ...extra,
  ]);

describe("status config.bootNotification (fromOptions)", () => {
  it("is null when no BootNotification override was given", () => {
    const svc = CLIChargePointService.fromOptions(options(), null);
    try {
      expect(svc.getStatus().config?.bootNotification).toBeNull();
    } finally {
      svc.cleanup();
    }
  });

  it("is the override when one was given", () => {
    const opts = {
      ...options(),
      bootNotification: { chargePointSerialNumber: "S-1" },
    };
    const svc = CLIChargePointService.fromOptions(opts, null);
    try {
      expect(svc.getStatus().config?.bootNotification).toEqual({
        chargePointSerialNumber: "S-1",
      });
    } finally {
      svc.cleanup();
    }
  });
});
