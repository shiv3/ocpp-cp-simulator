// Cost of one stepped advance (#1622): N stations on one stepped clock against
// a CSMS that answers at once, one simulated hour per advance, idle (Heartbeat
// only) and charging (a MeterValues every 60 s each). Wall time per advance
// and per frame; frames are real WebSocket messages.
//
//   bun run scripts/bench/steppedAdvanceBench.ts [counts, default 1,50,200] [log level]
//
// The log level installs the server's log sink, as `--log-level` does.
import { createChargePoint } from "../../packages/core/src/cp/infrastructure/charge-point/createChargePoint";
import { DefaultBootNotification } from "../../packages/core/src/cp/domain/types/OcppTypes";
import { installLogSink, parseLogLevel } from "../../apps/cli/src/logSink";
import { createSteppedTime } from "../../packages/core/src/cp/infrastructure/time/steppedTime";

const HOUR = 3_600_000;
const counts = (process.argv[2] ?? "1,50,200").split(",").map(Number);

const print = console.log.bind(console);
const level = parseLogLevel(process.argv[3]);
if (level) installLogSink({ level });

const server = Bun.serve({
  port: 0,
  fetch(req, srv) {
    const protocol = req.headers
      .get("sec-websocket-protocol")
      ?.split(",")[0]
      ?.trim();
    return srv.upgrade(req, {
      headers: protocol ? { "sec-websocket-protocol": protocol } : {},
    })
      ? undefined
      : new Response("upgrade required", { status: 426 });
  },
  websocket: {
    message(ws, message) {
      const frame = JSON.parse(String(message)) as unknown[];
      if (frame[0] !== 2) return;
      const now = new Date(0).toISOString();
      const payload =
        frame[2] === "BootNotification"
          ? { status: "Accepted", currentTime: now, interval: 300 }
          : frame[2] === "Heartbeat"
            ? { currentTime: now }
            : frame[2] === "StartTransaction"
              ? { transactionId: 1, idTagInfo: { status: "Accepted" } }
              : frame[2] === "Authorize"
                ? { idTagInfo: { status: "Accepted" } }
                : {};
      ws.send(JSON.stringify([3, frame[1], payload]));
    },
  },
});
const url = server.url.toString().replace(/^http/, "ws");

for (const n of counts) {
  for (const charging of [false, true]) {
    const time = createSteppedTime({
      start: Date.parse("2031-02-03T04:00:00Z"),
    });
    const cps = [];
    for (let i = 0; i < n; i++) {
      const id = `B${i}`;
      const cp = createChargePoint(
        id,
        DefaultBootNotification,
        1,
        `${url}${id}`,
        null,
        { enabled: true, interval: 60, value: 100 },
        null,
        {},
        [],
        "OCPP-1.6J",
        {},
        undefined,
        undefined,
        undefined,
        undefined,
        { clock: time.clockFor(id), seed: "bench" },
      );
      cp.events.on("error", () => undefined);
      time.attach(cp);
      cps.push(cp);
    }
    const t0 = performance.now();
    for (const cp of cps) cp.connect();
    const boot = await time.settle({ budgetMs: 120_000 });
    const tBoot = performance.now() - t0;
    if (charging) {
      for (const cp of cps) cp.startTransaction("TAG", 1);
      await time.settle({ budgetMs: 120_000 });
    }
    const t1 = performance.now();
    const r = await time.advance({ by: HOUR }, { budgetMs: 600_000 });
    const ms = performance.now() - t1;
    print(
      `stations=${n} ${charging ? "charging" : "idle    "} boot=${tBoot.toFixed(0)}ms settled=${boot.settled} | advance 1h: ${ms.toFixed(0)} ms, settled=${r.settled}, fired=${r.fired}, frames sent=${r.sent} received=${r.received}, ${(ms / Math.max(1, r.sent)).toFixed(2)} ms/frame`,
    );
    for (const cp of cps) cp.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
print(`peak rss=${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
server.stop(true);
process.exit(0);
