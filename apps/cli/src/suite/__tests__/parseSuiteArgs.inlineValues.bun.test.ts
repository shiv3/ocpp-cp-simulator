import { describe, expect, it } from "bun:test";

import { parseSuiteArgs } from "../parseSuiteArgs";

/** Connection flags take `--flag=value` like the suite's own flags do. */
describe("suite run: inline values of connection flags", () => {
  it("accepts --ws-url=… and --cp-id=…", () => {
    const parsed = parseSuiteArgs(
      ["--ws-url=ws://127.0.0.1:9000/ocpp", "--cp-id=CP-INLINE"],
      {},
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.args.options.wsUrl).toBe("ws://127.0.0.1:9000/ocpp");
    expect(parsed.args.options.cpId).toBe("CP-INLINE");
  });

  it("keeps an '=' inside the value", () => {
    const parsed = parseSuiteArgs(
      ["--ws-url=ws://127.0.0.1:9000/ocpp?a=b", "--cp-id", "CP-1"],
      {},
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.args.options.wsUrl).toBe("ws://127.0.0.1:9000/ocpp?a=b");
  });
});
